import { Request, Response } from "express";
import { TaskService } from "../services/task.service.js";
import { ListTasksQuery } from "../dto/task.dto.js";
import { RequestWithQuery } from "../../auth/middleware/validate-query.js";

export const createTaskController = (taskService:TaskService) => {

    const list = async (req:Request, res:Response) => {
        const filters = (req as RequestWithQuery<ListTasksQuery>).validatedQuery ?? {};
        const tasks = await taskService.list(req.userId!, filters);
        res.json({tasks});
    };

    const create = async (req:Request, res:Response) => {
        const task = await taskService.create(req.userId!, req.body);
        res.status(201).json({task});
    };

    const update = async (req:Request, res:Response) => {
        const task = await taskService.update(req.userId!, req.params.id as string, req.body);
        res.json({task});
    };

    const remove = async (req:Request, res:Response) => {
        await taskService.delete(req.userId!, req.params.id as string);
        res.json({message:"Task deleted"});
    };

    return {
        list,
        create,
        update,
        remove,
    };
};

export type TaskController = ReturnType<typeof createTaskController>;
