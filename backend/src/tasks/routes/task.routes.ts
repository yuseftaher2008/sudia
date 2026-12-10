import { Router } from "express";
import { TaskService } from "../services/task.service.js";
import { TokenService } from "../../auth/services/token.service.js";
import { requireAuth } from "../../auth/middleware/require-auth.js";
import { validate } from "../../auth/middleware/validate.js";
import { validateParams } from "../../courses/middleware/validate-params.js";
import { validateQuery } from "../../auth/middleware/validate-query.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { createTaskController } from "../controllers/task.controller.js";
import {
    CreateTaskDto,
    UpdateTaskDto,
    ListTasksQueryDto,
    TaskIdParam,
} from "../dto/task.dto.js";

export const createTaskRouter = (taskService:TaskService, tokenService:TokenService) => {
    const router = Router();
    const ctrl = createTaskController(taskService);
    const auth = requireAuth(tokenService);

    router.use(auth);

    router.get("/", validateQuery(ListTasksQueryDto), asyncHandler(ctrl.list));
    router.post("/", validate(CreateTaskDto), asyncHandler(ctrl.create));
    router.patch("/:id", validateParams(TaskIdParam), validate(UpdateTaskDto), asyncHandler(ctrl.update));
    router.delete("/:id", validateParams(TaskIdParam), asyncHandler(ctrl.remove));

    return router;
};
