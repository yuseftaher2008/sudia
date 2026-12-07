import { Request, Response, NextFunction } from "express";
import { ZodType } from "zod";
import { BadRequest } from "../../lib/errors.js";

// Same contract as auth's validate, but parses req.params (e.g. :id uuid).
export const validateParams = (schema:ZodType) => (req:Request,_res:Response,next:NextFunction) => {
    const result = schema.safeParse(req.params);
    if (!result.success){
        const details = result.error.issues
            .map(issue => `${issue.path.join(".") || "params"}: ${issue.message}`)
            .join("; ");
        return next(BadRequest(details));
    };
    req.params = result.data as typeof req.params;
    next();
};
