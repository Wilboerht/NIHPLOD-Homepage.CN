/**
 * 外部调度器触发端点
 * POST /api/cron/run
 * Authorization: Bearer <CRON_SECRET>
 *
 * 供多实例部署或 ENABLE_LOCAL_CRON=false 时，由外部调度器
 * （K8s CronJob、系统 crond、云函数定时触发器等）周期性调用，
 * 触发全部清理类及业务周期任务（运行记录与进程内 cron 一样落库 CronTaskRun）。
 *
 * Body（可选 JSON）：{ "taskName": "<任务名>" } 仅触发指定任务，
 * 与 /api/admin/cron-tasks 的手动触发等价；不传 body 时依次触发批处理任务。
 *
 * 并发保护：使用 CronTaskLock 持久锁 + 心跳续租（跨实例互斥），不再把整个批次包进
 * 数据库事务，避免 280 秒事务超时后锁提前释放、旧批次仍在执行导致重叠，也避免长事务占用连接。
 */
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { CRON_BATCH_DEFERRED_MESSAGE, runCleanupCronTasks, runCronTask } from "@/lib/cron-tasks";
import { acquireCronLock, releaseCronLock, startCronLockHeartbeat } from "@/lib/cron-lock";
import { apiConsole } from "@/lib/logger";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import { readTextBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";
// 与批处理软截止时间对齐：避免 serverless 平台默认函数时限在调度途中杀掉进程
export const maxDuration = 300;

/** 跨实例批处理锁名称；与 CronTaskLock 单任务锁命名空间隔离 */
const EXTERNAL_CRON_BATCH_LOCK = "__external_cron_batch__";
/** 批处理锁 TTL：远小于单任务超时；心跳每约 1/3 TTL 续租，进程崩溃后最多 2 分钟自动恢复 */
const BATCH_LOCK_TTL_MS = 2 * 60 * 1000;
/** 提前 60 秒停止启动新任务，为收尾、心跳停止与响应留出时间 */
const BATCH_DEADLINE_MS = 240_000;

type LockResult<T> = { locked: false } | { locked: true; value: T };

async function withExternalCronLock<T>(run: () => Promise<T>): Promise<LockResult<T>> {
  const owner = await acquireCronLock(EXTERNAL_CRON_BATCH_LOCK, BATCH_LOCK_TTL_MS);
  if (!owner) return { locked: false };
  const heartbeat = startCronLockHeartbeat(EXTERNAL_CRON_BATCH_LOCK, owner, BATCH_LOCK_TTL_MS);
  try {
    const value = await run();
    if (heartbeat.hasLostLock()) {
      throw new Error("批处理锁已丢失，结果可能已被其他实例并发执行");
    }
    return { locked: true, value };
  } finally {
    await heartbeat.stop();
    await releaseCronLock(EXTERNAL_CRON_BATCH_LOCK, owner);
  }
}

function alreadyRunningResponse() {
  return NextResponse.json(
    {
      success: false,
      error: { code: "ALREADY_RUNNING", message: "已有调度任务正在执行，请稍后重试" },
    },
    { status: 409 }
  );
}

export async function POST(request: NextRequest) {
  // IP 级限流：即使 secret 很强，也避免端点被无限尝试/滥用
  const limit = await rateLimit(getClientIP(request), "default", {
    maxRequests: 60,
    windowMs: 60 * 1000,
  });
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
      { status: 429 }
    );
  }

  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_SECRET_NOT_CONFIGURED", message: "CRON_SECRET 未配置" },
      },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const presented = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!presented) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401 }
    );
  }
  const bufA = Buffer.from(presented);
  const bufB = Buffer.from(cronSecret);
  if (bufA.length !== bufB.length || !timingSafeEqual(bufA, bufB)) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401 }
    );
  }

  // 可选 body：{ taskName } 仅触发指定任务
  let taskName: string | undefined;
  const bodyText = await readTextBody(request, BODY_LIMITS.cron);
  if (bodyText) {
    try {
      const body = JSON.parse(bodyText) as { taskName?: unknown };
      if (typeof body.taskName === "string" && body.taskName.length > 0) {
        taskName = body.taskName;
      }
    } catch {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_JSON", message: "请求体不是合法 JSON" } },
        { status: 400 }
      );
    }
  }

  try {
    if (taskName) {
      const lockedResult = await withExternalCronLock(() => runCronTask(taskName!, "external"));
      if (!lockedResult.locked) return alreadyRunningResponse();
      const result = lockedResult.value;
      if (!result.ok && result.error === "任务不存在") {
        return NextResponse.json(
          { success: false, error: { code: "TASK_NOT_FOUND", message: "任务不存在" } },
          { status: 404 }
        );
      }
      return NextResponse.json(
        { success: result.ok, data: { taskName, ...result } },
        { status: result.ok ? 200 : result.status === "SKIPPED" ? 409 : 500 }
      );
    }

    apiConsole.info("[CronRun] 外部调度器触发批处理任务");
    const deadlineAt = Date.now() + BATCH_DEADLINE_MS;
    const lockedResult = await withExternalCronLock(() =>
      runCleanupCronTasks("external", { deadlineAt })
    );
    if (!lockedResult.locked) return alreadyRunningResponse();
    const results = lockedResult.value;
    const failed = results.filter(
      (r) => !r.ok && !(r.status === "SKIPPED" && r.error === CRON_BATCH_DEFERRED_MESSAGE)
    );
    return NextResponse.json(
      { success: failed.length === 0, data: { results } },
      { status: failed.length === 0 ? 200 : 500 }
    );
  } catch (error) {
    apiConsole.error("[CronRun] 调度执行异常:", error);
    return NextResponse.json(
      {
        success: false,
        error: { code: "CRON_RUN_FAILED", message: "调度执行异常，请查看服务端日志" },
      },
      { status: 500 }
    );
  }
}
