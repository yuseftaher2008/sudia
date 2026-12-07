import { z } from "zod";

// FR-06: name required; courseCode and instructor optional.
// nullish allows explicit null to clear a field; empty string is
// normalized to null by the service.
export const CreateCourseDto = z.strictObject({
    name: z.string().trim().min(1, "Course name is required").max(200),
    courseCode: z.string().trim().max(50).nullish(),
    instructor: z.string().trim().max(200).nullish(),
});

// FR-08: edit — at least one field must be present.
export const UpdateCourseDto = z.strictObject({
    name: z.string().trim().min(1, "Course name is required").max(200).optional(),
    courseCode: z.string().trim().max(50).nullish(),
    instructor: z.string().trim().max(200).nullish(),
}).refine(
    (data) => Object.keys(data).length > 0,
    { message: "At least one field is required" }
);

export const CourseIdParam = z.object({
    id: z.uuid(),
});

export type CreateCourseInput = z.infer<typeof CreateCourseDto>;
export type UpdateCourseInput = z.infer<typeof UpdateCourseDto>;
