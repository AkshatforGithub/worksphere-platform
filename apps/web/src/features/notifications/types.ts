export type NotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string;
  projectId: string | null;
  taskId: string | null;
  readAt: string | null;
  createdAt: string;
};
