'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { surveyFields } from '../landing-content';

const fieldBaseClass =
  'mt-2 w-full rounded-[18px] border border-[#111827]/20 bg-white/70 px-4 py-3 text-sm text-[#111827] shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] transition placeholder:text-[#111827]/40 hover:border-[#111827]/25 focus:border-[#80A1C1] focus:outline-none focus:ring-4 focus:ring-[#80A1C1]/25';

export function ValidationSurveyForm() {
  const formId = useId();
  const [status, setStatus] = useState<'idle' | 'submitted'>('idle');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // TODO: Wire this placeholder to the future validation survey endpoint.
    setStatus('submitted');
  }

  return (
    <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
      {surveyFields.map((field) => {
        const id = `${formId}-${field.id}`;

        if (field.type === 'select') {
          return (
            <div key={field.id}>
              <label className="text-sm font-semibold text-[#111827]" htmlFor={id}>
                {field.label}
              </label>
              <select className={fieldBaseClass} id={id} name={field.id} defaultValue="" required>
                <option value="" disabled>
                  Select a role
                </option>
                {field.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          );
        }

        if (field.type === 'textarea') {
          return (
            <div key={field.id}>
              <label className="text-sm font-semibold text-[#111827]" htmlFor={id}>
                {field.label}
              </label>
              <textarea
                className={`${fieldBaseClass} min-h-28 resize-y`}
                id={id}
                name={field.id}
                placeholder={field.placeholder}
                required
              />
            </div>
          );
        }

        if (field.type === 'rating') {
          return (
            <fieldset key={field.id}>
              <legend className="text-sm font-semibold text-[#111827]">{field.label}</legend>
              <div
                className="mt-3 grid grid-cols-5 gap-2"
                role="radiogroup"
                aria-label={field.label}
              >
                {field.options.map((option) => {
                  const ratingId = `${id}-${option}`;

                  return (
                    <label className="cursor-pointer" htmlFor={ratingId} key={option}>
                      <input
                        className="peer sr-only"
                        id={ratingId}
                        name={field.id}
                        required
                        type="radio"
                        value={option}
                      />
                      <span className="flex min-h-12 items-center justify-center rounded-[18px] border border-[#111827]/20 bg-white/70 text-sm font-semibold text-[#111827]/75 shadow-[inset_0_1px_0_rgba(255,255,255,0.72)] transition hover:-translate-y-0.5 hover:border-[#80A1C1]/70 hover:bg-white peer-checked:-translate-y-0.5 peer-checked:border-[#9A4D24]/70 peer-checked:bg-[#FAD4C0]/80 peer-checked:text-[#111827] peer-checked:shadow-[0_12px_28px_rgba(249,164,116,0.28),inset_0_1px_0_rgba(255,255,255,0.7)] peer-focus-visible:ring-4 peer-focus-visible:ring-[#80A1C1]/30">
                        {option}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-[#111827]/60">1 = barely useful, 5 = very useful.</p>
            </fieldset>
          );
        }

        return (
          <div key={field.id}>
            <label className="text-sm font-semibold text-[#111827]" htmlFor={id}>
              {field.label}
            </label>
            <input
              className={fieldBaseClass}
              id={id}
              name={field.id}
              placeholder={field.placeholder}
              type="email"
            />
          </div>
        );
      })}

      <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center">
        <button
          className="inline-flex min-h-12 items-center justify-center rounded-full border border-transparent bg-[linear-gradient(135deg,#F9A474_0%,#F7B38E_55%,#FCD2B7_100%)] px-6 py-3 text-sm font-semibold text-[#1A120D] shadow-[0_2px_10px_rgba(0,0,0,0.12),inset_rgba(255,255,255,0.65)_0_6px_0_-5px,rgba(249,164,116,0.42)_0_10px_24px_-12px] transition hover:-translate-y-0.5 hover:shadow-[0_8px_22px_rgba(249,164,116,0.28)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#F9A474]/40 active:translate-y-0"
          type="submit"
        >
          Share my workflow
        </button>
        {status === 'submitted' ? (
          <p className="text-sm font-medium text-[#355C7D]" role="status">
            Response stored locally. Endpoint integration will be connected later.
          </p>
        ) : (
          <p className="text-sm text-[#111827]/60">No payment, signup, or sales call required.</p>
        )}
      </div>
    </form>
  );
}
