type Level = "info" | "warn" | "error";

const write = (level: Level, message: string, fields: Record<string, unknown>): void => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
};

export const log = {
  info: (message: string, fields: Record<string, unknown> = {}): void =>
    write("info", message, fields),
  warn: (message: string, fields: Record<string, unknown> = {}): void =>
    write("warn", message, fields),
  error: (message: string, fields: Record<string, unknown> = {}): void =>
    write("error", message, fields),
};
