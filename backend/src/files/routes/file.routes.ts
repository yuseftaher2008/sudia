import { Router } from "express";
import { FileService } from "../services/file.service.js";
import { TokenService } from "../../auth/services/token.service.js";
import { requireAuth } from "../../auth/middleware/require-auth.js";
import { validate } from "../../auth/middleware/validate.js";
import { validateQuery } from "../../auth/middleware/validate-query.js";
import { validateParams } from "../../courses/middleware/validate-params.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { createFileController } from "../controllers/file.controller.js";
import {
    SignUploadsDto,
    ConfirmUploadsDto,
    FileUrlQueryDto,
    FileIdParam,
} from "../dto/file.dto.js";
import { CourseIdParam } from "../../courses/dto/course.dto.js";
import { TaskIdParam } from "../../tasks/dto/task.dto.js";

// File routes are nested under their parent resource (/api/courses,
// /api/tasks) and file-scoped ops under /api/files. Each router carries its
// own auth + validation so mount points stay trivial.

export const createCourseFileRouter = (fileService:FileService, tokenService:TokenService) => {
    const router = Router();
    const ctrl = createFileController(fileService);
    const auth = requireAuth(tokenService);

    router.use(auth);

    router.post("/:id/files/urls", validateParams(CourseIdParam), validate(SignUploadsDto), asyncHandler(ctrl.signCourseUploads));
    router.post("/:id/files", validateParams(CourseIdParam), validate(ConfirmUploadsDto), asyncHandler(ctrl.confirmCourseUploads));
    router.get("/:id/files", validateParams(CourseIdParam), asyncHandler(ctrl.listCourseFiles));

    return router;
};

export const createTaskFileRouter = (fileService:FileService, tokenService:TokenService) => {
    const router = Router();
    const ctrl = createFileController(fileService);
    const auth = requireAuth(tokenService);

    router.use(auth);

    router.post("/:id/files/urls", validateParams(TaskIdParam), validate(SignUploadsDto), asyncHandler(ctrl.signTaskUploads));
    router.post("/:id/files", validateParams(TaskIdParam), validate(ConfirmUploadsDto), asyncHandler(ctrl.confirmTaskUploads));
    router.get("/:id/files", validateParams(TaskIdParam), asyncHandler(ctrl.listTaskFiles));

    return router;
};

export const createFileRouter = (fileService:FileService, tokenService:TokenService) => {
    const router = Router();
    const ctrl = createFileController(fileService);
    const auth = requireAuth(tokenService);

    router.use(auth);

    router.get("/:id/url", validateParams(FileIdParam), validateQuery(FileUrlQueryDto), asyncHandler(ctrl.getUrl));
    router.delete("/:id", validateParams(FileIdParam), asyncHandler(ctrl.remove));

    return router;
};
