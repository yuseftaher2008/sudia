import { CourseUncheckedCreateInput, CourseUncheckedUpdateInput } from "../../../generated/prisma/models.js";
import { prisma } from "../../lib/prisma.js";

export class CourseRepository {

    listByUser (userId:string){
        return prisma.course.findMany({
            where:{userId},
            orderBy:{createdAt:"desc"},
            // Linked task count for the delete dialog (FR-09 choice).
            include:{_count:{select:{tasks:true}}},
        });
    };

    findForUser (id:string, userId:string){
        return prisma.course.findFirst({
            where:{id, userId},
        });
    };

    create (userId:string, data:Omit<CourseUncheckedCreateInput, "userId">){
        return prisma.course.create({
            data:{...data, userId},
            // Same shape as listByUser so create responses round-trip cleanly.
            include:{_count:{select:{tasks:true}}},
        });
    };

    update (id:string, data:CourseUncheckedUpdateInput){
        return prisma.course.update({
            where:{id},
            data
        });
    };

    delete (id:string){
        return prisma.course.delete({
            where:{id}
        });
    };

    // FR-09 with ?tasks=delete: remove linked tasks and the course in one
    // transaction — tasks first, so nothing survives unlinked by SET NULL
    // after the user asked for both to go. Batch payload count = deleted tasks.
    deleteWithTasks (id:string){
        return prisma.$transaction([
            prisma.task.deleteMany({where:{courseId:id}}),
            prisma.course.delete({where:{id}}),
        ]);
    };
}
