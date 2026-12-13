import { StorageClient } from "@supabase/storage-js";
import { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } from "./env.js";

// Single private bucket for all attachments (FR-18–FR-23). Objects live at
// "{userId}/{uuid}{ext}" — the client filename never becomes part of the
// path; it is only kept in the File row as originalName.
export const ATTACHMENTS_BUCKET = "attachments";

// FR-20: PDF, PNG, JPG, DOCX, TXT — up to 10 MB each. Mirrored as bucket
// settings so even a signed upload URL cannot exceed them.
export const MAX_FILE_SIZE = 10 * 1024 * 1024;
export const ALLOWED_MIME_TYPES = [
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/jpg",
    "text/plain",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

const client = new StorageClient(`${SUPABASE_URL}/storage/v1`, {
    apikey:SUPABASE_SERVICE_ROLE_KEY,
    Authorization:`Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
});
const bucket = () => client.from(ATTACHMENTS_BUCKET);

/** Idempotent bucket bootstrap (scripts/ensure-bucket.ts). */
export async function ensureAttachmentsBucket (): Promise<void> {
    const { error: getError } = await client.getBucket(ATTACHMENTS_BUCKET);
    if (!getError) return; // already exists
    if (!/not found|404/i.test(getError.message)) throw getError;

    const { error } = await client.createBucket(ATTACHMENTS_BUCKET, {
        public: false,
        fileSizeLimit: MAX_FILE_SIZE,
        allowedMimeTypes: [...ALLOWED_MIME_TYPES],
    });
    if (error && !/already exists/i.test(error.message)) throw error;
}

/** Step ① of a direct upload: short-lived URL the browser PUTs to. */
export async function signUploadUrl (path:string){
    const { data, error } = await bucket().createSignedUploadUrl(path, {upsert:false});
    if (error || !data) throw new Error(`Failed to sign upload URL: ${error?.message ?? "no data"}`);
    return data; // { signedUrl, token, path }
};

/** Confirm-time existence + real size check (client claims are not trusted). */
export async function statObject (path:string): Promise<{size:number} | null>{
    const slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash);
    const name = path.slice(slash + 1);
    const { data, error } = await bucket().list(dir, {search:name, limit:100});
    if (error) throw new Error(`Failed to stat object: ${error.message}`);
    const entry = data?.find((file:{name:string}) => file.name === name);
    if (!entry) return null;
    return {size:Number(entry.metadata?.size ?? 0)};
};

/** Short-lived read URL for view/download (FR-21/FR-22). */
export async function signDownloadUrl (
    path:string,
    expiresInSeconds:number,
    options?:{download?:string},
): Promise<string>{
    const { data, error } = await bucket().createSignedUrl(path, expiresInSeconds, options);
    if (error || !data?.signedUrl) throw new Error(`Failed to sign download URL: ${error?.message ?? "no url"}`);
    return data.signedUrl;
};

/**
 * Best-effort object cleanup, always called AFTER the DB rows are gone:
 * an orphaned object is invisible and harmless, a row pointing at a
 * deleted object would give users broken file links.
 */
export async function removeObjectsBestEffort (paths:string[]): Promise<void>{
    if (paths.length === 0) return;
    try {
        const { error } = await bucket().remove(paths);
        if (error) console.error("[storage] failed to remove objects:", error.message);
    } catch (err) {
        console.error("[storage] failed to remove objects:", err);
    };
};
