export interface PendingRegistration {
  name: string;
  username?: string;
  email: string;
  password: string;
  existingAccount?: boolean;
}
