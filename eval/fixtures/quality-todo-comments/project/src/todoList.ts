// A todo-list domain model: the word "todo" here is not a marker.
export interface TodoItem {
  readonly title: string;
  readonly isDone: boolean;
}
