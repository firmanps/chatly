import { CircleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function ErrorAlert({
  message,
  hint,
}: {
  message: string;
  hint?: string;
}) {
  return (
    <Alert variant="destructive" className="login-alert">
      <CircleAlert aria-hidden="true" />
      <div className="min-w-0">
        <AlertTitle className="login-alert-message whitespace-normal">
          {message}
        </AlertTitle>
        {hint && (
          <AlertDescription className="login-alert-hint">
            {hint}
          </AlertDescription>
        )}
      </div>
    </Alert>
  );
}
