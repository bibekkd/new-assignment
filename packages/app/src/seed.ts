/** A small fixed syllabus so both clients start from the same tasks. */
import type { TaskStatus } from "@alcovia/core";

export interface SeedTask {
  taskId: string;
  subjectId: string;
  chapterId: string;
  title: string;
  status: TaskStatus;
}

export const SEED_TASKS: SeedTask[] = [
  { taskId: "math-ch1-t1", subjectId: "Math", chapterId: "Algebra", title: "Linear equations", status: "not_started" },
  { taskId: "math-ch1-t2", subjectId: "Math", chapterId: "Algebra", title: "Quadratic equations", status: "not_started" },
  { taskId: "math-ch2-t1", subjectId: "Math", chapterId: "Geometry", title: "Triangles", status: "not_started" },
  { taskId: "sci-ch1-t1", subjectId: "Science", chapterId: "Biology", title: "The cell", status: "not_started" },
  { taskId: "sci-ch1-t2", subjectId: "Science", chapterId: "Biology", title: "Photosynthesis", status: "not_started" },
  { taskId: "sci-ch2-t1", subjectId: "Science", chapterId: "Physics", title: "Newton's laws", status: "not_started" },
];

export const SUBJECTS = ["Math", "Science"];
