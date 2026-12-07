import { useState, type FormEvent } from "react";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { Modal } from "./Modal";
import { SpinnerIcon } from "./Icon";
import { ApiError, coursesApi, type Course } from "../lib/api";
import {
  courseSchema,
  fieldErrorsFromZod,
  type CourseFormValues,
  type FieldErrors,
} from "../lib/schemas";

interface CourseFormDialogProps {
  /** Present → edit mode (FR-08); absent → create mode (FR-06). */
  course?: Course;
  onClose: () => void;
  onSaved: (course: Course) => void;
}

const NAME_FIELD = "name";
const CODE_FIELD = "courseCode";
const INSTRUCTOR_FIELD = "instructor";

export function CourseFormDialog({ course, onClose, onSaved }: CourseFormDialogProps) {
  const isEdit = course !== undefined;

  const [values, setValues] = useState<CourseFormValues>({
    name: course?.name ?? "",
    courseCode: course?.courseCode ?? "",
    instructor: course?.instructor ?? "",
  });
  const [errors, setErrors] = useState<
    FieldErrors<typeof NAME_FIELD | typeof CODE_FIELD | typeof INSTRUCTOR_FIELD>
  >({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const setField = (field: keyof CourseFormValues, value: string) => {
    setValues((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const parsed = courseSchema.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrorsFromZod(parsed.error));
      return;
    }
    setErrors({});

    // Empty optionals are sent as null so the backend clears stale values.
    const input = {
      name: parsed.data.name,
      courseCode: parsed.data.courseCode || null,
      instructor: parsed.data.instructor || null,
    };

    setSaving(true);
    try {
      const { course: saved } = isEdit
        ? await coursesApi.update(course.id, input)
        : await coursesApi.create(input);
      onSaved(saved);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : "Something went wrong. Please try again."
      );
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={saving} labelledBy="course-form-title">
      <div className="modal-head">
        <p className="form-eyebrow">{isEdit ? "Edit course" : "New course"}</p>
        <h2 className="modal-title" id="course-form-title">
          {isEdit ? "Edit course" : "Add course"}
        </h2>
      </div>

      {formError ? (
        <Alert onDismiss={() => setFormError(null)}>{formError}</Alert>
      ) : null}

      <form className="form" onSubmit={onSubmit} noValidate>
        <Field
          label="Course name"
          name={NAME_FIELD}
          value={values.name}
          onChange={(event) => setField(NAME_FIELD, event.target.value)}
          placeholder="e.g. Data Structures"
          hint="Required"
          error={errors[NAME_FIELD]}
          autoComplete="off"
          disabled={saving}
          autoFocus
        />
        <Field
          label="Course code"
          name={CODE_FIELD}
          value={values.courseCode}
          onChange={(event) => setField(CODE_FIELD, event.target.value)}
          placeholder="e.g. CS201"
          error={errors[CODE_FIELD]}
          autoComplete="off"
          disabled={saving}
        />
        <Field
          label="Instructor"
          name={INSTRUCTOR_FIELD}
          value={values.instructor}
          onChange={(event) => setField(INSTRUCTOR_FIELD, event.target.value)}
          placeholder="e.g. Dr. Smith"
          error={errors[INSTRUCTOR_FIELD]}
          autoComplete="off"
          disabled={saving}
        />

        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? (
              <>
                <SpinnerIcon className="spin" />
                Saving…
              </>
            ) : isEdit ? (
              "Save changes"
            ) : (
              "Add course"
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
