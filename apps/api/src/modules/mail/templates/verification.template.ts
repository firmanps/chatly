export function verificationTemplate(otp: string): string {
  return `
    <div style="
      max-width: 480px;
      margin: 30px auto;
      padding: 32px;
      font-family: Arial, sans-serif;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
    ">
      <h2 style="text-align: center;">
        Verify your email
      </h2>

      <p style="color: #6b7280; text-align: center;">
        Enter the verification code below
        to complete your registration.
      </p>

      <div style="
        background: #f3f4f6;
        padding: 20px;
        border-radius: 8px;
        text-align: center;
        font-size: 32px;
        font-weight: bold;
        letter-spacing: 8px;
      ">
        ${otp}
      </div>

      <p style="color: #6b7280; text-align: center;">
        This code has a maximum validity of 5 minutes.
      </p>

      <hr style="border: 1px solid #e5e7eb;" />

      <p style="color: #9ca3af; font-size: 12px;">
        If you did not request this verification,
        please ignore this email.
        Do not share this code with anyone.
      </p>
    </div>
  `;
}
