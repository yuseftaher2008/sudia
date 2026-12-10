import { useCallback, useEffect, useState } from "react";
import { DeskHeader } from "../components/DeskHeader";
import { Alert } from "../components/Alert";
import { CourseFormDialog } from "../components/CourseFormDialog";
import { DeleteCourseDialog } from "../components/DeleteCourseDialog";
import { PencilIcon, PlusIcon, SpinnerIcon, TrashIcon, LibraryAddIcon } from "../components/Icon";
import { ApiError, coursesApi, type Course } from "../lib/api";

type DialogState =
  | { mode: "create" }
  | { mode: "edit"; course: Course }
  | { mode: "delete"; course: Course }
  | null;

export function Courses() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setIsLoading(true);
    try {
      const { courses } = await coursesApi.list();
      setCourses(courses);
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.message : "Something went wrong. Please try again."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onSaved = (saved: Course) => {
    setCourses((prev) => {
      if (!prev) return prev;
      const exists = prev.some((course) => course.id === saved.id);
      return exists
        ? prev.map((course) => (course.id === saved.id ? saved : course))
        : [...prev, saved];
    });
    setDialog(null);
  };

  // The dialog owns its own closing: after deleting linked tasks it stays
  // open to report how many were removed, then closes via Done (FR-09).
  const onDeleted = (id: string) => {
    setCourses((prev) => prev?.filter((course) => course.id !== id) ?? prev);
  };

  const isEmpty = courses !== null && courses.length === 0;

  return (
    <div className="desk">
      <DeskHeader />

      <main className="desk-main desk-main-wide">
        <div className="desk-page-head">
          <div className="desk-page-titles">
            <p className="form-eyebrow">My courses</p>
            <h1 className="desk-title">Courses</h1>
            <p className="form-lede">Everything you are taking this term, in one place.</p>
          </div>
          <button
            type="button"
            className="btn btn-primary desk-page-action"
            onClick={() => setDialog({ mode: "create" })}
          >
            <PlusIcon />
            New course
          </button>
        </div>

        {loadError ? (
          <Alert title="Couldn’t load your courses" onDismiss={() => setLoadError(null)}>
            {loadError}{" "}
            <button type="button" className="link" onClick={() => void load()}>
              Try again
            </button>
          </Alert>
        ) : null}

        {isLoading ? (
          <p className="desk-loading" role="status">
            <SpinnerIcon className="spin" />
            Loading courses…
          </p>
        ) : null}

        {!isLoading && courses !== null && courses.length > 0 ? (
          <ul className="course-list">
            {courses.map((course) => (
              <li key={course.id} className="course-item">
                <div className="course-info">
                  <h2 className="course-name">{course.name}</h2>
                  <p className="course-meta">
                    {course.courseCode ? (
                      <span className="course-chip">{course.courseCode}</span>
                    ) : null}
                    {course.instructor ? (
                      <span className="course-instructor">{course.instructor}</span>
                    ) : null}
                    {!course.courseCode && !course.instructor ? (
                      <span className="course-instructor">No details yet</span>
                    ) : null}
                  </p>
                </div>
                <div className="course-actions">
                  <button
                    type="button"
                    className="btn course-edit-btn"
                    aria-label={`Edit ${course.name}`}
                    onClick={() => setDialog({ mode: "edit", course })}
                  >
                    <PencilIcon />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-danger"
                    aria-label={`Delete ${course.name}`}
                    onClick={() => setDialog({ mode: "delete", course })}
                  >
                    <TrashIcon />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        {isEmpty ? (
          <div className="course-empty">
            <span className="course-empty-icon" aria-hidden="true">
              <LibraryAddIcon />
            </span>
            <p className="course-empty-title">No courses yet</p>
            <p className="course-empty-text">
              Create your first course to start organizing your term.
            </p>
            <button
              type="button"
              className="btn btn-primary course-empty-cta"
              onClick={() => setDialog({ mode: "create" })}
            >
              Add your first course
            </button>
          </div>
        ) : null}

        <p className="desk-footer">Studia · your study desk</p>
      </main>

      {dialog?.mode === "create" ? (
        <CourseFormDialog onClose={() => setDialog(null)} onSaved={onSaved} />
      ) : null}

      {dialog?.mode === "edit" ? (
        <CourseFormDialog
          course={dialog.course}
          onClose={() => setDialog(null)}
          onSaved={onSaved}
        />
      ) : null}

      {dialog?.mode === "delete" ? (
        <DeleteCourseDialog
          course={dialog.course}
          onClose={() => setDialog(null)}
          onDeleted={onDeleted}
        />
      ) : null}
    </div>
  );
}
