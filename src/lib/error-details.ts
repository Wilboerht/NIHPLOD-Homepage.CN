export interface ErrorDetails {
  name: string;
  message: string;
  stack?: string;
  digest?: string;
}

export function getErrorDetails(error: unknown): ErrorDetails {
  if (error instanceof Error) {
    const digest = (error as Error & { digest?: unknown }).digest;
    return {
      name: error.name || "Error",
      message: error.message || "",
      stack: error.stack,
      digest: typeof digest === "string" ? digest : undefined,
    };
  }
  if (typeof error === "string") {
    return { name: "Error", message: error };
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    return {
      name: typeof record.name === "string" ? record.name : "UnknownError",
      message: typeof record.message === "string" ? record.message : String(error),
      stack: typeof record.stack === "string" ? record.stack : undefined,
      digest: typeof record.digest === "string" ? record.digest : undefined,
    };
  }
  return { name: "UnknownError", message: error == null ? "" : String(error) };
}
