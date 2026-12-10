import { Request, Response } from "express";
import { CourseService } from "../services/course.service.js";
import { DeleteCourseQuery } from "../dto/course.dto.js";
import { RequestWithQuery } from "../../auth/middleware/validate-query.js";

export const createCourseController = (courseService:CourseService) => {

    const list = async (req:Request, res:Response) => {
        const courses = await courseService.list(req.userId!);
        res.json({courses});
    };

    const create = async (req:Request, res:Response) => {
        const course = await courseService.create(req.userId!, req.body);
        res.status(201).json({course});
    };

    const update = async (req:Request, res:Response) => {
        const course = await courseService.update(req.userId!, req.params.id as string, req.body);
        res.json({course});
    };

    const remove = async (req:Request, res:Response) => {
        const {tasks} = (req as RequestWithQuery<DeleteCourseQuery>).validatedQuery ?? {};
        const {deletedTasks} = await courseService.delete(req.userId!, req.params.id as string, tasks ?? "keep");
        res.json({message:"Course deleted", deletedTasks});
    };

    return {
        list,
        create,
        update,
        remove,
    };
};

export type CourseController = ReturnType<typeof createCourseController>;
