import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseWorkAssignmentBindings } from "../src/service/work-assignment-bindings.mjs";
export async function verifyWorkAssignmentFile(path) {
  if (typeof path !== "string")
    throw Error(
      "Usage: node scripts/verify-work-assignments.mjs BINDINGS.json",
    );
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > 262144)
    throw Error("Binding file must be a regular file no larger than 256 KiB");
  const bindings = parseWorkAssignmentBindings(await readFile(path, "utf8"));
  return {
    valid: true,
    configuredBindings: bindings.length,
    createsGrant: false,
    networkConnections: 0,
    liveExecution: "not-verified",
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.stdout.write(
      JSON.stringify(await verifyWorkAssignmentFile(process.argv[2])) + "\n",
    );
  } catch {
    process.stderr.write(
      "Invalid binding file. Verify the exact schema, reviewed selector and finite expiry.\n",
    );
    process.exitCode = 1;
  }
}
