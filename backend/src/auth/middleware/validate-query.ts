import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { BadRequest } from "../../lib/errors.js";


export const validateQuery = (schema:ZodType) => (req:Request,_res:Response,next:NextFunction) => {
    const result = schema.safeParse(req.query);
    if (!result.success){
        const details = result.error.issues
            .map(issue => `${issue.path.join(".") || "query"}: ${issue.message}`)
            .join("; ");
        return next(BadRequest(details));
    };
    (req as Request & {validatedQuery?:unknown}).validatedQuery = result.data;
    next();
};

export type RequestWithQuery<T> = Request & {validatedQuery?:T};
