export interface PendingRegistration {
  name: string;
  email: string;
  password: string;
  existingAccount?: boolean;
}
