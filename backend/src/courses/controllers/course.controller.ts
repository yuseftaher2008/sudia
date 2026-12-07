import { Request, Response } from "express";
import { CourseService } from "../services/course.service.js";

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
        await courseService.delete(req.userId!, req.params.id as string);
        res.json({message:"Course deleted"});
    };

    return {
        list,
        create,
        update,
        remove,
    };
};

export type CourseController = ReturnType<typeof createCourseController>;
