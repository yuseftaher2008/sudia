import { randomUUID } from "node:crypto";
import { FileRepository } from "../repositorys/file.repository.js";
import { CourseRepository } from "../../courses/repositorys/course.repository.js";
import {
    SignUploadsInput,
    ConfirmUploadsInput,
    extensionOf,
    MAX_FILE_SIZE,
} from "../dto/file.dto.js";
import { BadRequest, Conflict, NotFound } from "../../lib/errors.js";
import {
    signUploadUrl,
    statObject,
    signDownloadUrl,
    removeObjectsBestEffort,
} from "../../lib/storage.js";

// View/download URLs live long enough to open a file, short enough to be
// useless if leaked (FR-21/FR-22 access window).
const READ_URL_TTL_SECONDS = 60 * 10;

// Paths are always minted by this service: "{userId}/{uuid}.{ext}".
const PATH_BASENAME_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg|jpeg|docx|txt)$/;

type Parent = {courseId:string | null, taskId:string | null};

export class FileService {

    constructor (
        private fileRepository:FileRepository,
        private courseRepository:CourseRepository,
    ){};

    // ——— Step ①: sign direct-upload URLs (FR-18/FR-19) ———

    async signCourseUploads (userId:string, courseId:string, input:SignUploadsInput){
        await this.assertCourse(courseId, userId);
        return this.signUploads(userId, input);
    };

    async signTaskUploads (userId:string, taskId:string, input:SignUploadsInput){
        await this.assertTask(taskId, userId);
        return this.signUploads(userId, input);
    };

    // ——— Step ③: confirm the upload and attach ———

    async confirmCourseUploads (userId:string, courseId:string, input:ConfirmUploadsInput){
        await this.assertCourse(courseId, userId);
        return this.confirm(userId, input, {courseId, taskId:null});
    };

    async confirmTaskUploads (userId:string, taskId:string, input:ConfirmUploadsInput){
        await this.assertTask(taskId, userId);
        return this.confirm(userId, input, {courseId:null, taskId});
    };

    // ——— Reads (FR-18/FR-19: files appear on the course/task) ———

    async listCourseFiles (userId:string, courseId:string){
        await this.assertCourse(courseId, userId);
        return this.fileRepository.listByCourse(courseId);
    };

    async listTaskFiles (userId:string, taskId:string){
        await this.assertTask(taskId, userId);
        return this.fileRepository.listByTask(taskId);
    };

    async getDownloadUrl (userId:string, fileId:string, download:boolean){
        const file = await this.fileRepository.findForUser(fileId, userId);
        if (!file) throw NotFound("File not found");

        const url = await signDownloadUrl(
            file.storagePath,
            READ_URL_TTL_SECONDS,
            download ? {download:file.originalName} : undefined,
        );
        return {
            url,
            expiresAt:new Date(Date.now() + READ_URL_TTL_SECONDS * 1000).toISOString(),
        };
    };

    // ——— Delete (FR-23) ———

    async delete (userId:string, fileId:string){
        const file = await this.fileRepository.findForUser(fileId, userId);
        if (!file) throw NotFound("File not found");

        // Row first: even if the storage sweep fails, the file can no
        // longer be opened (no URL can be minted for a missing row).
        await this.fileRepository.delete(fileId);
        await removeObjectsBestEffort([file.storagePath]);
    };

    // ——— Internals ———

    private async signUploads (userId:string, input:SignUploadsInput){
        const uploads:{path:string, uploadUrl:string, token:string}[] = [];
        for (const meta of input.files){
            const path = `${userId}/${randomUUID()}.${extensionOf(meta.name)}`;
            const {signedUrl, token} = await signUploadUrl(path);
            uploads.push({path, uploadUrl:signedUrl, token});
        };
        return uploads;
    };

    private async confirm (userId:string, input:ConfirmUploadsInput, parent:Parent){
        const rows = [];
        for (const item of input.files){
            // The path must be one this service would have minted for this
            // user — a client can only echo paths it was issued.
            const basename = item.path.startsWith(`${userId}/`)
                ? item.path.slice(userId.length + 1)
                : null;
            if (!basename || !PATH_BASENAME_RE.test(basename))
                throw BadRequest(`Invalid upload path for "${item.name}"`);

            // Trust storage, not the client: the object must exist and fit.
            const stat = await statObject(item.path);
            if (!stat)
                throw BadRequest(`Upload for "${item.name}" was not found — please upload the file again`);
            if (stat.size <= 0 || stat.size > MAX_FILE_SIZE)
                throw BadRequest(`"${item.name}" exceeds the 10 MB limit`);

            rows.push({
                userId,
                ...parent,
                originalName:item.name,
                storagePath:item.path,
                mimeType:item.mime,
                sizeBytes:stat.size,
            });
        };

        // One object can only be attached once (storagePath is unique).
        const existing = await this.fileRepository.findByStoragePaths(rows.map((row) => row.storagePath));
        if (existing.length > 0) throw Conflict("One of these files is already attached");

        try {
            await this.fileRepository.createMany(rows);
        } catch (err) {
            if ((err as {code?:string}).code === "P2002")
                throw Conflict("One of these files is already attached");
            throw err;
        };

        return this.fileRepository.listByStoragePaths(rows.map((row) => row.storagePath));
    };

    private async assertCourse (courseId:string, userId:string){
        const course = await this.courseRepository.findForUser(courseId, userId);
        if (!course) throw NotFound("Course not found");
    };

    private async assertTask (taskId:string, userId:string){
        const task = await this.fileRepository.findTaskForUser(taskId, userId);
        if (!task) throw NotFound("Task not found");
    };
}
