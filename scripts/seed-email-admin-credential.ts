/**
 * 一次性写入/更新阿里云邮箱管理后台凭据（postmaster）。
 *
 * 用法（推荐在服务器上执行，密码只存在于当前进程环境，不写入仓库）：
 *   EMAIL_ADMIN_PASSWORD='...' npx tsx scripts/seed-email-admin-credential.ts
 *
 * 也支持交互式输入：不设置 EMAIL_ADMIN_PASSWORD 时在终端提示输入。
 * 密码加密后写入 EmailAdminCredential，脚本不会打印明文。
 */
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { config } from "dotenv";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { encryptEmailSecret } from "../src/lib/email/credentials";
import { isValidEmailAddress } from "../src/lib/email/address";

config({ path: ".env.local" });
config({ path: ".env" });

const provider = "aliyun-enterprise-mail";

async function readPassword(): Promise<string> {
  const rl = createInterface({ input, output });
  try {
    return (await rl.question("请输入 postmaster 管理员密码（输入内容会显示）：")).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL 未配置");
  }

  const account = (process.env.EMAIL_ADMIN_ACCOUNT || "postmaster@nihplod.cn").trim();
  if (!isValidEmailAddress(account)) {
    throw new Error("管理员账号格式不正确");
  }
  let password = process.env.EMAIL_ADMIN_PASSWORD?.trim() ?? "";
  if (!password) {
    password = await readPassword();
  }
  if (!password) {
    throw new Error("未提供管理员密码");
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg(new pg.Pool({ connectionString })),
  });

  try {
    const existing = await prisma.emailAdminCredential.findUnique({ where: { provider } });
    const credential = await prisma.emailAdminCredential.upsert({
      where: { provider },
      create: {
        provider,
        consoleUrl: "https://qiye.aliyun.com/",
        account,
        passwordEnc: encryptEmailSecret(password),
      },
      update: {
        account,
        passwordEnc: encryptEmailSecret(password),
      },
    });

    console.log(
      `${existing ? "已更新" : "已创建"}邮箱管理员凭据：${credential.account}（密码已加密存储，未输出明文）`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("[SeedEmailAdminCredential] 失败:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
