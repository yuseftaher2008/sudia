import { CourseModel } from "../../../generated/prisma/models.js";
import { CourseRepository } from "../repositorys/course.repository.js";
import { FileRepository } from "../../files/repositorys/file.repository.js";
import { CreateCourseInput, UpdateCourseInput } from "../dto/course.dto.js";
import { NotFound } from "../../lib/errors.js";
import { removeObjectsBestEffort } from "../../lib/storage.js";

export class CourseService {

    constructor (
        private courseRepository:CourseRepository,
        private fileRepository:FileRepository,
    ){};

    list (userId:string){
        return this.courseRepository.listByUser(userId);
    };

    create (userId:string, data:CreateCourseInput){
        return this.courseRepository.create(userId, {
            name:data.name,
            courseCode:data.courseCode ?? null,
            instructor:data.instructor ?? null,
        });
    };

    async update (userId:string, id:string, data:UpdateCourseInput){

        const existing = await this.courseRepository.findForUser(id, userId);
        if (!existing) throw NotFound("Course not found");

        return this.courseRepository.update(id, {
            ...(data.name !== undefined && {name:data.name}),
            ...(data.courseCode !== undefined && {courseCode:data.courseCode}),
            ...(data.instructor !== undefined && {instructor:data.instructor}),
        });
    };

    async delete (userId:string, id:string, taskPolicy:"keep" | "delete" = "keep"){

        const existing = await this.courseRepository.findForUser(id, userId);
        if (!existing) throw NotFound("Course not found");

        // Collect storage paths BEFORE the rows cascade away: the course's
        // own files (FR-09) and — when chosen — its tasks' files (FR-16).
        const paths = (await this.fileRepository.listPathsByCourse(id)).map((row) => row.storagePath);
        if (taskPolicy === "delete")
            paths.push(...(await this.fileRepository.listPathsByTasksInCourse(id)).map((row) => row.storagePath));

        // FR-09: default keeps linked tasks (they become unlinked via the
        // FK's SetNull); ?tasks=delete removes them in the same transaction.
        let deletedTasks = 0;
        if (taskPolicy === "delete"){
            const [taskDeletions] = await this.courseRepository.deleteWithTasks(id);
            deletedTasks = taskDeletions.count;
        } else {
            await this.courseRepository.delete(id);
        };

        // DB rows first, then best-effort storage sweep (see storage.ts).
        await removeObjectsBestEffort(paths);

        return {deletedTasks};
    };
}
