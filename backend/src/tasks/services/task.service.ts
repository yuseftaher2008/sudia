import { TaskRepository } from "../repositorys/task.repository.js";
import { CourseRepository } from "../../courses/repositorys/course.repository.js";
import { CreateTaskInput, UpdateTaskInput, ListTasksQuery } from "../dto/task.dto.js";
import { NotFound } from "../../lib/errors.js";

const emptyToNull = (value:string | null | undefined) => (value?.trim() ? value.trim() : null);

const toDate = (value:string) => new Date(value);

export class TaskService {

    constructor (
        private taskRepository:TaskRepository,
        private courseRepository:CourseRepository,
    ){};

    list (userId:string, filters:ListTasksQuery){
        return this.taskRepository.listByUser(userId, filters);
    };

    async create (userId:string, data:CreateTaskInput){

        if (data.courseId) await this.assertCourse(data.courseId, userId);

        return this.taskRepository.create(userId, {
            title:data.title,
            description:emptyToNull(data.description),
            courseId:data.courseId ?? null,
            dueDate:data.dueDate ? toDate(data.dueDate) : null,
            priority:data.priority ?? "MEDIUM",  
            completed:false,                     
        });
    };

    async update (userId:string, id:string, data:UpdateTaskInput){

        const existing = await this.taskRepository.findForUser(id, userId);
        if (!existing) throw NotFound("Task not found");

        // FR-11: linking to a course must be one of the student's own.
        if (data.courseId !== undefined && data.courseId !== null)
            await this.assertCourse(data.courseId, userId);

        return this.taskRepository.update(id, {
            ...(data.title !== undefined && {title:data.title}),
            ...(data.description !== undefined && {description:emptyToNull(data.description)}),
            ...(data.courseId !== undefined && {courseId:data.courseId ?? null}),
            ...(data.dueDate !== undefined && {dueDate:data.dueDate ? toDate(data.dueDate) : null}),
            ...(data.priority !== undefined && {priority:data.priority}),
            ...(data.completed !== undefined && {completed:data.completed}),
        });
    };

    async delete (userId:string, id:string){

        const existing = await this.taskRepository.findForUser(id, userId);
        if (!existing) throw NotFound("Task not found");


        await this.taskRepository.delete(id);
    };

    private async assertCourse (courseId:string, userId:string){
        const course = await this.courseRepository.findForUser(courseId, userId);
        if (!course) throw NotFound("Course not found");
    };
}
