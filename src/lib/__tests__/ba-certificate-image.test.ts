import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { parsePreviewWidth, prepareCertificateImage } from "@/lib/ba-certificate-image";

async function createPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .png()
    .toBuffer();
}

describe("ba-certificate-image", () => {
  it("clamps preview width", () => {
    expect(parsePreviewWidth("720")).toBe(720);
    expect(parsePreviewWidth("10")).toBe(120);
    expect(parsePreviewWidth("99999")).toBe(1600);
    expect(parsePreviewWidth("abc")).toBeUndefined();
    expect(parsePreviewWidth(null)).toBeUndefined();
  });

  it("returns null when no optimization is requested", async () => {
    const png = await createPng(200, 300);
    const response = new Response(new Uint8Array(png), {
      headers: { "content-type": "image/png" },
    });
    await expect(prepareCertificateImage(response, {})).resolves.toBeNull();
  });

  it("resizes and converts to webp", async () => {
    const png = await createPng(400, 600);
    const response = new Response(new Uint8Array(png), {
      headers: { "content-type": "image/png" },
    });
    const variant = await prepareCertificateImage(response, { width: 200, format: "webp" });
    expect(variant?.contentType).toBe("image/webp");
    const metadata = await sharp(variant!.body).metadata();
    expect(metadata.width).toBe(200);
    expect(metadata.height).toBe(300);
  });

  it("keeps png when only width is provided", async () => {
    const png = await createPng(400, 600);
    const response = new Response(new Uint8Array(png), {
      headers: { "content-type": "image/png" },
    });
    const variant = await prepareCertificateImage(response, { width: 200 });
    expect(variant?.contentType).toBe("image/png");
    const metadata = await sharp(variant!.body).metadata();
    expect(metadata.width).toBe(200);
  });
});
