import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, stat, unlink, open } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  S3Client,
  CreateMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { HTTPException } from "hono/http-exception";
import { PART, partLength, type Part, type Asset } from "../shared/contracts";
import { digest } from "./media";

export const path = (id: string, leaf: string) => join(root, id, leaf);
const {
  R2_ACCOUNT_ID: account,
  R2_ACCESS_KEY_ID: key,
  R2_SECRET_ACCESS_KEY: secret,
  R2_BUCKET: bucket,
} = process.env;
const simulator = process.env.EDITORI_R2_SIMULATOR;
if (
  simulator &&
  (!/^http:\/\/127\.0\.0\.1:\d+\/cdn-cgi\/local\/r2\/s3$/.test(simulator) ||
    account !== "local" ||
    key !== "local-key" ||
    secret !== "local-secret")
)
  throw Error("Only local test credentials may be used with the R2 simulator.");
if (account && !simulator && !/^[a-f0-9]{32}$/i.test(account))
  throw Error("R2_ACCOUNT_ID must be the 32-character Cloudflare account ID.");
if (
  [account, key, secret, bucket].some(Boolean) &&
  ![account, key, secret, bucket].every(Boolean)
)
  throw Error("Configure all four R2 variables or omit them for disk mode.");
const r2 = account
  ? new S3Client({
      endpoint: simulator ?? "https://" + account + ".r2.cloudflarestorage.com",
      region: "auto",
      credentials: { accessKeyId: key!, secretAccessKey: secret! },
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
    })
  : undefined;
export const mode = r2 ? "r2" : "disk";
const catalogue = mode + ".sqlite";
export const root = resolve(
  process.env.EDITORI_DATA ||
    (!existsSync(join(".editori", catalogue)) &&
    existsSync(join(".cutroom", catalogue))
      ? ".cutroom"
      : ".editori"),
);

// Only records created before the rename lack a prefix. Keep their object
// keys stable, including partially uploaded files and in-flight exports.
export type StoredFile = Pick<Asset, "id" | "objectPrefix">;
export const objectPrefix = r2 ? ("editori" as const) : undefined;
const loc = ({ id, objectPrefix }: StoredFile, leaf = "source") => ({
  Bucket: bucket,
  Key: (objectPrefix ?? "cutroom") + "/" + id + "/" + leaf,
});
export const folder = async (id: string) => {
  await mkdir(join(root, id), { recursive: true });
};
export type Upload = Asset & { remoteId?: string; remoteParts?: Part[] };

export async function initiate(id: string) {
  await folder(id);
  if (!r2) return;
  const x = await r2.send(
    new CreateMultipartUploadCommand({
      ...loc({ id, objectPrefix }),
      ContentType: "application/octet-stream",
    }),
  );
  if (!x.UploadId) throw Error("Could not start remote upload");
  return x.UploadId;
}
const multipart = (a: Upload) => ({ ...loc(a), UploadId: a.remoteId });
export async function sign(a: Upload, number: number) {
  if (!r2) return;
  return getSignedUrl(
    r2,
    new UploadPartCommand({
      ...multipart(a),
      PartNumber: number,
      ContentLength: partLength(a.bytes, number),
    }),
    { expiresIn: 900 },
  );
}
export const exists = async (file: string) =>
  stat(file)
    .then((s) => s.size)
    .catch((e) => {
      if (e.code === "ENOENT") return 0;
      throw e;
    });
export const remove = async (file: string) =>
  unlink(file).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
// Only these generated filenames are scratch space. Never remove published
// files, originals or resumable parts. The queue has one owner per directory.
const scratchName =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|mp4|png|partial|input(?:\.tmp)?)$/;
export async function clearScratch(id: string) {
  // A queued export can be cancelled before the worker creates its folder.
  const names = await readdir(join(root, id)).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (const name of names) {
    if (scratchName.test(name)) await remove(path(id, name));
  }
}
export async function parts(a: Upload): Promise<Part[]> {
  if (r2) {
    // Acknowledge each signed PUT in SQLite. Older uploads used ListParts.
    if (a.remoteParts) return a.remoteParts;
    const result = await r2.send(new ListPartsCommand(multipart(a)));
    return (result.Parts ?? []).map((p) => ({
      number: p.PartNumber!,
      etag: p.ETag!,
      bytes: p.Size!,
    }));
  }
  const rows: Part[] = [];
  for (let number = 1; number <= Math.ceil(a.bytes / PART); number++) {
    const file = path(a.id, "part-" + number),
      bytes = await exists(file);
    if (bytes) {
      const sha256 = await digest(file);
      rows.push({ number, bytes, etag: sha256, sha256 });
    }
  }
  return rows;
}
export async function writePart(a: Upload, n: number, request: Request) {
  const size = partLength(a.bytes, n);
  if (
    r2 ||
    !request.body ||
    Number(request.headers.get("content-length")) !== size
  )
    throw new HTTPException(400, { message: "Incorrect part size." });
  const tmp = path(a.id, randomUUID() + ".partial");
  let bytes = 0;
  const hash = createHash("sha256");
  try {
    const reader = request.body.getReader();
    const target = await open(tmp, "wx");
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > size) throw new HTTPException(413);
        hash.update(value);
        await target.writeFile(value);
      }
    } finally {
      await target.close();
    }
    if (
      bytes !== size ||
      request.headers.get("x-part-digest") !== hash.digest("hex")
    )
      throw new HTTPException(422, { message: "Part checksum mismatch." });
    await rename(tmp, path(a.id, "part-" + n));
  } finally {
    await remove(tmp);
  }
}
export async function assembled(a: Upload) {
  if (!r2) return (await exists(path(a.id, "source"))) === a.bytes;
  try {
    return (
      (await r2.send(new HeadObjectCommand(loc(a)))).ContentLength === a.bytes
    );
  } catch (e: any) {
    if (e.$metadata?.httpStatusCode === 404) return false;
    throw e;
  }
}
export async function complete(a: Upload) {
  if (await assembled(a)) return;
  const rows = (await parts(a)).sort((x, y) => x.number - y.number);
  if (
    rows.length !== Math.ceil(a.bytes / PART) ||
    rows.some(
      (p, i) => p.number !== i + 1 || p.bytes !== partLength(a.bytes, p.number),
    )
  )
    throw new HTTPException(409, {
      message: "Some upload parts are missing. Select the same file to resume.",
    });
  if (
    rows.every((row) => row.sha256) &&
    createHash("sha256")
      .update(rows.map((row) => row.sha256).join(""))
      .digest("hex") !== a.fingerprint
  ) {
    throw new HTTPException(422, {
      message:
        "File integrity check failed. Reselect the original file to repair the upload.",
    });
  }
  if (r2) {
    await r2.send(
      new CompleteMultipartUploadCommand({
        ...multipart(a),
        MultipartUpload: {
          Parts: rows.map((p) => ({ PartNumber: p.number, ETag: p.etag })),
        },
      }),
    );
  } else {
    const tmp = path(a.id, "assembly.tmp");
    await pipeline(
      (async function* () {
        for (const p of rows)
          yield* createReadStream(path(a.id, "part-" + p.number));
      })(),
      createWriteStream(tmp),
    );
    if ((await exists(tmp)) !== a.bytes) throw new Error("Source size changed");
    await rename(tmp, path(a.id, "source"));
    await clearParts(a);
  }
  if (!(await assembled(a))) throw new Error("Source could not be verified");
}
async function clearParts(a: Upload) {
  for (let n = 1; n <= Math.ceil(a.bytes / PART); n++)
    await remove(path(a.id, "part-" + n));
  await remove(path(a.id, "assembly.tmp"));
  await clearScratch(a.id);
}
// Analysis uses the published editor proxies, never signed URLs or original files.
export function analysisSource(
  a: Asset,
  destination: string,
  signal: AbortSignal,
  remaining: number,
) {
  const leaf = a.meta!.kind === "image" ? "preview.png" : "preview.mp4";
  return fetchPublished(a, leaf, destination, signal, remaining);
}

export async function fetchPublished(
  ref: StoredFile,
  leaf: string,
  destination: string,
  signal: AbortSignal,
  remaining: number,
) {
  if (!r2) return { file: path(ref.id, leaf), bytes: 0 };
  const res = await r2.send(new GetObjectCommand(loc(ref, leaf)), {
    abortSignal: signal,
  });
  const bytes = res.ContentLength;
  if (!res.Body || !bytes || bytes > remaining) {
    await res.Body?.transformToWebStream().cancel();
    throw new HTTPException(422, {
      message: "A media preview is unavailable or exceeds the size limit.",
    });
  }
  await pipeline(
    res.Body.transformToWebStream() as any,
    createWriteStream(destination, { flags: "wx" }),
    { signal },
  );
  if ((await exists(destination)) !== bytes) throw Error("Incomplete preview");
  return { file: destination, bytes };
}
export async function fetchSource(a: Upload, signal: AbortSignal) {
  const file = path(a.id, "source");
  if (r2 && (await exists(file)) !== a.bytes) {
    const res = await r2.send(new GetObjectCommand(loc(a)), {
      abortSignal: signal,
    });
    if (!res.Body || res.ContentLength !== a.bytes)
      throw Error("Incomplete object");
    await pipeline(
      res.Body.transformToWebStream() as any,
      createWriteStream(file + ".tmp"),
      { signal },
    );
    await rename(file + ".tmp", file);
  }
  if ((await exists(file)) !== a.bytes) throw Error("Missing source");
  if (r2 && !a.meta) {
    // Validate actual object bytes independently of client-supplied part receipts.
    const fingerprint = createHash("sha256");
    const handle = await open(file, "r");
    try {
      const block = Buffer.allocUnsafe(Math.min(PART, a.bytes));
      for (let offset = 0; offset < a.bytes; offset += PART) {
        const size = Math.min(PART, a.bytes - offset);
        let read = 0;
        while (read < size) {
          const { bytesRead } = await handle.read(
            block,
            read,
            size - read,
            offset + read,
          );
          if (!bytesRead) throw Error("Incomplete R2 source");
          read += bytesRead;
        }
        fingerprint.update(
          createHash("sha256").update(block.subarray(0, size)).digest("hex"),
        );
      }
    } finally {
      await handle.close();
    }
    if (fingerprint.digest("hex") !== a.fingerprint)
      throw Error("R2 upload integrity check failed");
  }
  if (a.meta && (await digest(file)) !== a.meta.sha256)
    throw Error("The source changed after upload.");
  return file;
}
export async function publish(
  file: StoredFile,
  leaf: string,
  tmp: string,
  type: string,
  signal: AbortSignal,
) {
  if (r2) {
    await r2.send(
      new PutObjectCommand({
        ...loc(file, leaf),
        Body: createReadStream(tmp),
        ContentType: type,
        ContentDisposition:
          leaf.startsWith("result.") || leaf.startsWith("result-")
            ? 'attachment; filename="editori-' +
              file.id.slice(0, 8) +
              "." +
              leaf.split(".").pop() +
              '"'
            : undefined,
        ContentLength: (await stat(tmp)).size,
      }),
      { abortSignal: signal },
    );
    await remove(tmp);
  } else await rename(tmp, path(file.id, leaf));
}
export function signedRead(file: StoredFile, leaf: string, head: boolean) {
  if (!r2) return;
  return getSignedUrl(
    r2,
    head
      ? new HeadObjectCommand(loc(file, leaf))
      : new GetObjectCommand(loc(file, leaf)),
    { expiresIn: 600 },
  );
}
export async function discard(a: Upload) {
  if (r2 && a.remoteId && a.state === "uploading") {
    try {
      await r2.send(new AbortMultipartUploadCommand(multipart(a)));
    } catch (e: any) {
      if (e.$metadata?.httpStatusCode !== 404) throw e;
    }
  }
  if (!r2) await clearParts(a);
  for (const leaf of [
    "source",
    "thumbnail.jpg",
    "preview.mp4",
    "preview.png",
  ]) {
    if (r2) await r2.send(new DeleteObjectCommand(loc(a, leaf)));
    await remove(path(a.id, leaf));
  }
  await remove(path(a.id, "source.tmp"));
}
export async function removePublished(file: StoredFile, leaf: string) {
  if (r2) await r2.send(new DeleteObjectCommand(loc(file, leaf)));
  else await remove(path(file.id, leaf));
}
export async function eraseResult(file: StoredFile, leaf: string) {
  await removePublished(file, leaf);
  await clearScratch(file.id);
}
