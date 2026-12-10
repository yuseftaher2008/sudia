import { CourseModel } from "../../../generated/prisma/models.js";
import { CourseRepository } from "../repositorys/course.repository.js";
import { CreateCourseInput, UpdateCourseInput } from "../dto/course.dto.js";
import { NotFound } from "../../lib/errors.js";

export class CourseService {

    constructor (
        private courseRepository:CourseRepository,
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

        // FR-09: default keeps linked tasks (they become unlinked via the
        // FK's SetNull); ?tasks=delete removes them in the same transaction.
        if (taskPolicy === "delete"){
            const [taskDeletions] = await this.courseRepository.deleteWithTasks(id);
            return {deletedTasks:taskDeletions.count};
        };

        await this.courseRepository.delete(id);
        return {deletedTasks:0};
    };
}
