import { useState } from "react";
import { Alert } from "./Alert";
import { Modal } from "./Modal";
import { SpinnerIcon, TrashIcon } from "./Icon";
import { ApiError, coursesApi, type Course } from "../lib/api";

interface DeleteCourseDialogProps {
  course: Course;
  onClose: () => void;
  onDeleted: (id: string) => void;
}

/** FR-09: confirm before hard-deleting a course and its files. */
export function DeleteCourseDialog({ course, onClose, onDeleted }: DeleteCourseDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const onConfirm = async () => {
    setError(null);
    setDeleting(true);
    try {
      await coursesApi.remove(course.id);
      onDeleted(course.id);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Something went wrong. Please try again."
      );
      setDeleting(false);
    }
  };

  return (
    <Modal onClose={onClose} closeDisabled={deleting} labelledBy="delete-course-title">
      <span className="modal-icon" aria-hidden="true">
        <TrashIcon />
      </span>

      <div className="modal-head">
        <h2 className="modal-title" id="delete-course-title">
          Delete this course?
        </h2>
      </div>

      {error ? <Alert onDismiss={() => setError(null)}>{error}</Alert> : null}

      <p className="modal-lede">
        <strong className="modal-strong">{course.name}</strong> will be permanently deleted along
        with its attached files. Tasks linked to this course are kept.
      </p>

      <p className="modal-warning">This cannot be undone</p>

      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={deleting}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={deleting}>
          {deleting ? (
            <>
              <SpinnerIcon className="spin" />
              Deleting…
            </>
          ) : (
            "Delete"
          )}
        </button>
      </div>
    </Modal>
  );
}
