import { z } from "zod";

// FR-13: priority is Low/Medium/High; new tasks default to Medium (service).
export const TaskPriorityDto = z.enum(["LOW", "MEDIUM", "HIGH"]);

// FR-10: title required, description optional.
// FR-11/FR-12: optional course link (uuid) and due date (date only).
// nullish allows explicit null to clear a field; empty string is
// normalized to null by the service.
export const CreateTaskDto = z.strictObject({
    title: z.string().trim().min(1, "Task title is required").max(200),
    description: z.string().trim().max(2000).nullish(),
    courseId: z.uuid().nullish(),
    dueDate: z.iso.date().nullish(),
    priority: TaskPriorityDto.optional(),
});

// FR-14/FR-15: edit details and/or toggle completed — at least one field.
export const UpdateTaskDto = z.strictObject({
    title: z.string().trim().min(1, "Task title is required").max(200).optional(),
    description: z.string().trim().max(2000).nullish(),
    courseId: z.uuid().nullish(),
    dueDate: z.iso.date().nullish(),
    priority: TaskPriorityDto.optional(),
    completed: z.boolean().optional(),
}).refine(
    (data) => Object.keys(data).length > 0,
    { message: "At least one field is required" }
);

// FR-17: filter the list by course, status and priority.
export const ListTasksQueryDto = z.strictObject({
    courseId: z.uuid().optional(),
    status: z.enum(["todo", "done"]).optional(),
    priority: TaskPriorityDto.optional(),
});

export const TaskIdParam = z.object({
    id: z.uuid(),
});

export type CreateTaskInput = z.infer<typeof CreateTaskDto>;
export type UpdateTaskInput = z.infer<typeof UpdateTaskDto>;
export type ListTasksQuery = z.infer<typeof ListTasksQueryDto>;
