import { Router } from "express";
import { CourseService } from "../services/course.service.js";
import { TokenService } from "../../auth/services/token.service.js";
import { requireAuth } from "../../auth/middleware/require-auth.js";
import { validate } from "../../auth/middleware/validate.js";
import { validateParams } from "../middleware/validate-params.js";
import { validateQuery } from "../../auth/middleware/validate-query.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { createCourseController } from "../controllers/course.controller.js";
import {
    CreateCourseDto,
    UpdateCourseDto,
    DeleteCourseQueryDto,
    CourseIdParam,
} from "../dto/course.dto.js";

export const createCourseRouter = (courseService:CourseService, tokenService:TokenService) => {
    const router = Router();
    const ctrl = createCourseController(courseService);
    const auth = requireAuth(tokenService);

    router.use(auth);

    router.get("/", asyncHandler(ctrl.list));
    router.post("/", validate(CreateCourseDto), asyncHandler(ctrl.create));
    router.patch("/:id", validateParams(CourseIdParam), validate(UpdateCourseDto), asyncHandler(ctrl.update));
    router.delete("/:id", validateParams(CourseIdParam), validateQuery(DeleteCourseQueryDto), asyncHandler(ctrl.remove));

    return router;
};
