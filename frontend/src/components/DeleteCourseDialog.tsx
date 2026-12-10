import { useState } from "react";
import { Alert } from "./Alert";
import { Modal } from "./Modal";
import { CheckIcon, SpinnerIcon, TrashIcon } from "./Icon";
import { ApiError, coursesApi, type Course } from "../lib/api";

interface DeleteCourseDialogProps {
  course: Course;
  onClose: () => void;
  onDeleted: (id: string) => void;
}

type TaskPolicy = "keep" | "delete";

/**
 * FR-09: confirm before hard-deleting a course. When the course has linked
 * tasks, the user must explicitly choose between keeping them (they become
 * unlinked) or deleting them too — no option is preselected and the confirm
 * button stays disabled until a choice is made.
 */
export function DeleteCourseDialog({ course, onClose, onDeleted }: DeleteCourseDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [policy, setPolicy] = useState<TaskPolicy | null>(null);
  const [deletedTasks, setDeletedTasks] = useState<number | null>(null);

  const taskCount = course._count?.tasks ?? 0;
  const mustChoose = taskCount > 0;

  const onConfirm = async () => {
    if (mustChoose && policy === null) return;
    setError(null);
    setDeleting(true);
    try {
      const { deletedTasks: removed } = await coursesApi.remove(
        course.id,
        mustChoose ? { tasks: policy as TaskPolicy } : undefined
      );
      onDeleted(course.id);
      setDeleting(false);
      if (removed > 0) {
        // Stay open to report exactly what the choice removed.
        setDeletedTasks(removed);
      } else {
        onClose();
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Something went wrong. Please try again."
      );
      setDeleting(false);
    }
  };

  // Success state after removing linked tasks along with the course.
  if (deletedTasks !== null) {
    return (
      <Modal onClose={onClose} closeDisabled={false} labelledBy="delete-course-title">
        <span className="modal-icon modal-icon-success" aria-hidden="true">
          <CheckIcon />
        </span>

        <div className="modal-head">
          <h2 className="modal-title" id="delete-course-title">
            Course deleted
          </h2>
        </div>

        <p className="modal-lede">
          <strong className="modal-strong">{course.name}</strong> and its {deletedTasks} linked{" "}
          {deletedTasks === 1 ? "task was" : "tasks were"} permanently deleted.
        </p>

        <div className="modal-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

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
        with its attached files.
      </p>

      {mustChoose ? (
        <fieldset className="delete-choice" disabled={deleting}>
          <legend className="delete-choice-legend">
            This course has {taskCount} linked {taskCount === 1 ? "task" : "tasks"}. What should
            happen to them?
          </legend>

          <label className="delete-choice-option">
            <input
              type="radio"
              name="delete-course-task-policy"
              value="keep"
              checked={policy === "keep"}
              onChange={() => setPolicy("keep")}
            />
            <span className="delete-choice-body">
              <span className="delete-choice-title">Keep the tasks</span>
              <span className="delete-choice-hint">
                They stay in your list, unlinked from this course.
              </span>
            </span>
          </label>

          <label className="delete-choice-option delete-choice-option-danger">
            <input
              type="radio"
              name="delete-course-task-policy"
              value="delete"
              checked={policy === "delete"}
              onChange={() => setPolicy("delete")}
            />
            <span className="delete-choice-body">
              <span className="delete-choice-title">Delete the tasks as well</span>
              <span className="delete-choice-hint">
                Removes the {taskCount} linked {taskCount === 1 ? "task" : "tasks"} permanently.
              </span>
            </span>
          </label>
        </fieldset>
      ) : null}

      <p className="modal-warning">This cannot be undone</p>

      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={deleting}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={onConfirm}
          disabled={deleting || (mustChoose && policy === null)}
        >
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
