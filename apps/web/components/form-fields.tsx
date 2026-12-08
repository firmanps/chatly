import type { InputHTMLAttributes } from 'react';

export function Field({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input className="field-input" {...props} />
    </label>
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
