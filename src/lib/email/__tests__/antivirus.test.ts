import { describe, expect, it } from "vitest";
import { parseClamAvReply } from "@/lib/email/antivirus";

describe("parseClamAvReply", () => {
  it("recognizes clean streams", () => {
    expect(parseClamAvReply("stream: OK\0")).toEqual({ status: "CLEAN" });
  });

  it("extracts the signature for infected streams", () => {
    expect(parseClamAvReply("stream: Eicar-Test-Signature FOUND\0")).toEqual({
      status: "INFECTED",
      signature: "Eicar-Test-Signature",
    });
  });

  it("treats unknown replies as scan errors", () => {
    expect(parseClamAvReply("stream: INSTREAM size limit exceeded. ERROR\0")).toEqual({
      status: "ERROR",
      error: "stream: INSTREAM size limit exceeded. ERROR",
    });
    expect(parseClamAvReply("")).toEqual({ status: "ERROR", error: "病毒扫描无响应" });
  });
});
