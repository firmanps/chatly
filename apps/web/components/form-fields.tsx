'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useId, useState, type InputHTMLAttributes } from 'react';
import { Input } from '@/components/ui/input';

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
    <div className="field">
      <label className="field-label" htmlFor={fieldId}>{label}</label>
      <div className={isPassword ? 'password-field' : undefined}>
        <Input {...props} id={fieldId} type={isPassword && visible ? 'text' : type} />
        {isPassword && (
          <button type="button" className="password-toggle"
            aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            aria-controls={fieldId} disabled={props.disabled}
            onClick={() => setVisible((value) => !value)}
          >
            <Icon size={20} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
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
    <div className="code">
      <input
        aria-label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        onChange={(event) =>
          onChange(event.target.value.replace(/\D/g, '').slice(0, 6))
        }
      />
      {Array.from({ length: 6 }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          data-active={Math.min(value.length, 5) === index}
        >
          {value[index]}
        </span>
      ))}
    </div>
  );
}
