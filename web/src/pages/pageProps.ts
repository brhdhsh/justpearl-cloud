import type { User } from '../api';

export interface PageProps {
  user: User;
  params: Record<string, string>;
  navigate: (hash: string) => void;
  onUnauthorized: () => void;
  onUserUpdated: (user: User) => void;
}
