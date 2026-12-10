import { TaskUncheckedCreateInput, TaskUncheckedUpdateInput } from "../../../generated/prisma/models.js";
import { prisma } from "../../lib/prisma.js";

export interface TaskListFilters {
    courseId?:string;
    status?:"todo" | "done";
    priority?:"LOW" | "MEDIUM" | "HIGH";
}

export class TaskRepository {

    listByUser (userId:string, filters:TaskListFilters = {}){
        return prisma.task.findMany({
            where:{
                userId,
                ...(filters.courseId && {courseId:filters.courseId}),
                ...(filters.status && {completed:filters.status === "done"}),
                ...(filters.priority && {priority:filters.priority}),
            },
            orderBy:[
                {dueDate:{sort:"asc", nulls:"last"}},
                {createdAt:"desc"},
            ],
        });
    };

    findForUser (id:string, userId:string){
        return prisma.task.findFirst({
            where:{id, userId},
        });
    };

    create (userId:string, data:Omit<TaskUncheckedCreateInput, "userId">){
        return prisma.task.create({
            data:{...data, userId},
        });
    };

    update (id:string, data:TaskUncheckedUpdateInput){
        return prisma.task.update({
            where:{id},
            data
        });
    };

    delete (id:string){
        return prisma.task.delete({
            where:{id}
        });
    };
}
