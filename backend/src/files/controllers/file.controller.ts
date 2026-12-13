import { Request, Response } from "express";
import { FileService } from "../services/file.service.js";
import { FileUrlQuery } from "../dto/file.dto.js";
import { RequestWithQuery } from "../../auth/middleware/validate-query.js";

export const createFileController = (fileService:FileService) => {

    // ——— Course-scoped ———

    const signCourseUploads = async (req:Request, res:Response) => {
        const uploads = await fileService.signCourseUploads(req.userId!, req.params.id as string, req.body);
        res.status(201).json({uploads});
    };

    const confirmCourseUploads = async (req:Request, res:Response) => {
        const files = await fileService.confirmCourseUploads(req.userId!, req.params.id as string, req.body);
        res.status(201).json({files});
    };

    const listCourseFiles = async (req:Request, res:Response) => {
        const files = await fileService.listCourseFiles(req.userId!, req.params.id as string);
        res.json({files});
    };

    // ——— Task-scoped ———

    const signTaskUploads = async (req:Request, res:Response) => {
        const uploads = await fileService.signTaskUploads(req.userId!, req.params.id as string, req.body);
        res.status(201).json({uploads});
    };

    const confirmTaskUploads = async (req:Request, res:Response) => {
        const files = await fileService.confirmTaskUploads(req.userId!, req.params.id as string, req.body);
        res.status(201).json({files});
    };

    const listTaskFiles = async (req:Request, res:Response) => {
        const files = await fileService.listTaskFiles(req.userId!, req.params.id as string);
        res.json({files});
    };

    // ——— File-scoped ———

    const getUrl = async (req:Request, res:Response) => {
        const {download} = (req as RequestWithQuery<FileUrlQuery>).validatedQuery ?? {};
        const result = await fileService.getDownloadUrl(req.userId!, req.params.id as string, download === "1");
        res.json(result);
    };

    const remove = async (req:Request, res:Response) => {
        await fileService.delete(req.userId!, req.params.id as string);
        res.json({message:"File deleted"});
    };

    return {
        signCourseUploads,
        confirmCourseUploads,
        listCourseFiles,
        signTaskUploads,
        confirmTaskUploads,
        listTaskFiles,
        getUrl,
        remove,
    };
};

export type FileController = ReturnType<typeof createFileController>;
