import { z } from "zod";

// FR-20: only PDF, PNG, JPG, DOCX and TXT files of up to 10 MB each,
// max 10 files per request (SRD is silent on counts; agreed cap).
export const MAX_FILES_PER_REQUEST = 10;
export const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "docx", "txt"];
const ALLOWED_MIMES = [
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/jpg",
    "text/plain",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

export const extensionOf = (name:string) => name.toLowerCase().split(".").pop() ?? "";

// Shared FR-20 check for both sign (metadata) and confirm (echoed metadata).
const checkFileType = (name:string, mime:string, ctx:z.RefinementCtx, size?:number) => {
    const ext = extensionOf(name);
    if (!ALLOWED_EXTENSIONS.includes(ext))
        ctx.addIssue({
            code: "custom",
            path: ["name"],
            message: `Unsupported file type ".${ext}". Allowed types: PDF, PNG, JPG, DOCX, TXT`,
        });
    if (!ALLOWED_MIMES.includes(mime))
        ctx.addIssue({
            code: "custom",
            path: ["mime"],
            message: `Unsupported file type "${mime}". Allowed types: PDF, PNG, JPG, DOCX, TXT`,
        });
    if (size !== undefined && size > MAX_FILE_SIZE)
        ctx.addIssue({
            code: "custom",
            path: ["size"],
            message: `Files must be 10 MB or smaller ("${name}" is ${(size / (1024 * 1024)).toFixed(1)} MB)`,
        });
};

// Step ①: what the browser wants to upload.
export const FileMetaDto = z.strictObject({
    name: z.string().trim().min(1, "File name is required").max(255),
    size: z.number().int().positive(),
    mime: z.string().trim().min(1).max(255),
}).superRefine((file, ctx) => checkFileType(file.name, file.mime, ctx, file.size));

export const SignUploadsDto = z.strictObject({
    files: z.array(FileMetaDto)
        .min(1, "At least one file is required")
        .max(MAX_FILES_PER_REQUEST, `A maximum of ${MAX_FILES_PER_REQUEST} files can be uploaded at once`),
});

// Step ③: the browser echoes the paths it was issued; size is NOT echoed —
// the real size comes from storage at confirm time.
export const ConfirmUploadsDto = z.strictObject({
    files: z.array(z.strictObject({
        path: z.string().min(1).max(512),
        name: z.string().trim().min(1, "File name is required").max(255),
        mime: z.string().trim().min(1).max(255),
    }).superRefine((file, ctx) => checkFileType(file.name, file.mime, ctx)))
        .min(1, "At least one file is required")
        .max(MAX_FILES_PER_REQUEST, `A maximum of ${MAX_FILES_PER_REQUEST} files can be confirmed at once`),
});

// FR-21: ?download=1 serves the file as an attachment instead of inline.
export const FileUrlQueryDto = z.strictObject({
    download: z.enum(["0", "1"]).optional(),
});

export const FileIdParam = z.object({
    id: z.uuid(),
});

export type FileMetaInput = z.infer<typeof FileMetaDto>;
export type SignUploadsInput = z.infer<typeof SignUploadsDto>;
export type ConfirmUploadsInput = z.infer<typeof ConfirmUploadsDto>;
export type FileUrlQuery = z.infer<typeof FileUrlQueryDto>;
