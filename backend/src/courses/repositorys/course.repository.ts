import { CourseUncheckedCreateInput, CourseUncheckedUpdateInput } from "../../../generated/prisma/models.js";
import { prisma } from "../../lib/prisma.js";

export class CourseRepository {

    listByUser (userId:string){
        return prisma.course.findMany({
            where:{userId},
            orderBy:{createdAt:"desc"},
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
}
