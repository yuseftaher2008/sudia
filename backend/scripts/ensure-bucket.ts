// Idempotent Supabase Storage bootstrap for the attachments bucket (FR-20).
// Run once per environment: npm run bucket:ensure
import { ensureAttachmentsBucket } from "../src/lib/storage.js";

ensureAttachmentsBucket()
    .then(() => {
        console.log("attachments bucket is ready");
        process.exit(0);
    })
    .catch((err) => {
        console.error("failed to ensure attachments bucket:", err);
        process.exit(1);
    });
