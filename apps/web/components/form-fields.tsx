'use client';

import { Button } from '@/components/ui/button';
import { Eye, EyeOff } from 'lucide-react';
import { useId, useState, type InputHTMLAttributes } from 'react';
import { Input } from '@/components/ui/input';
import { Field as FormField, FieldLabel } from '@/components/ui/field';
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from '@/components/ui/input-otp';
import { REGEXP_ONLY_DIGITS } from 'input-otp';

export function Field({
  label,
  id,
  type,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const [visible, setVisible] = useState(false);
  const isPassword = type === 'password';
  const Icon = visible ? EyeOff : Eye;
  return (
    <FormField className="field gap-1.5">
      <FieldLabel className="field-label" htmlFor={fieldId}>
        {label}
      </FieldLabel>
      <div className={isPassword ? 'password-field' : undefined}>
        <Input
          {...props}
          id={fieldId}
          type={isPassword && visible ? 'text' : type}
        />
        {isPassword && (
          <Button
            variant="ghost"
            type="button"
            className="password-toggle"
            aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            aria-controls={fieldId}
            disabled={props.disabled}
            onClick={() => setVisible((value) => !value)}
          >
            <Icon size={20} aria-hidden="true" />
          </Button>
        )}
      </div>
    </FormField>
  );
}

export function EmailField() {
  return (
    <Field
      label="Email"
      name="email"
      type="email"
      maxLength={254}
      autoComplete="email"
      placeholder="you@example.com"
      required
    />
  );
}

export function CodeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <InputOTP
      aria-label="6-digit code"
      maxLength={6}
      pattern={REGEXP_ONLY_DIGITS}
      value={value}
      onChange={onChange}
      containerClassName="justify-center"
    >
      <InputOTPGroup className="gap-2" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <InputOTPSlot
            key={index}
            index={index}
            className="size-9 rounded-lg border text-base font-semibold shadow-xs sm:size-11"
          />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}
