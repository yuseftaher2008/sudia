import { FileUncheckedCreateInput } from "../../../generated/prisma/models.js";
import { prisma } from "../../lib/prisma.js";

export class FileRepository {

    listByCourse (courseId:string){
        return prisma.file.findMany({
            where:{courseId},
            orderBy:{createdAt:"asc"},
        });
    };

    listByTask (taskId:string){
        return prisma.file.findMany({
            where:{taskId},
            orderBy:{createdAt:"asc"},
        });
    };

    findForUser (id:string, userId:string){
        return prisma.file.findFirst({
            where:{id, userId},
        });
    };

    createMany (rows:Omit<FileUncheckedCreateInput, "id" | "createdAt">[]){
        return prisma.file.createMany({data:rows});
    };

    findByStoragePaths (paths:string[]){
        return prisma.file.findMany({
            where:{storagePath:{in:paths}},
            select:{storagePath:true},
        });
    };

    listByStoragePaths (paths:string[]){
        return prisma.file.findMany({
            where:{storagePath:{in:paths}},
            orderBy:{createdAt:"asc"},
        });
    };

    findTaskForUser (taskId:string, userId:string){
        return prisma.task.findFirst({
            where:{id:taskId, userId},
            select:{id:true},
        });
    };

    // Storage sweeps need the paths before the parent rows cascade away.
    listPathsByCourse (courseId:string){
        return prisma.file.findMany({
            where:{courseId},
            select:{storagePath:true},
        });
    };

    listPathsByTask (taskId:string){
        return prisma.file.findMany({
            where:{taskId},
            select:{storagePath:true},
        });
    };

    listPathsByTasksInCourse (courseId:string){
        return prisma.file.findMany({
            where:{task:{courseId}},
            select:{storagePath:true},
        });
    };

    delete (id:string){
        return prisma.file.delete({
            where:{id},
        });
    };
}
