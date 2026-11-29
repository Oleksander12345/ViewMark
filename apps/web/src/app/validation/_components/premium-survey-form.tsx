'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { surveyFields } from '../landing-content';

const fieldBaseClass =
  'mt-2 w-full rounded-2xl border border-[#D2D2D7] bg-[#F5F5F7] px-4 py-3 text-sm text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition placeholder:text-[#86868B] hover:border-[#A1A1A6] focus:border-[#5856D6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#5856D6]/18';

export function PremiumSurveyForm() {
  const formId = useId();
  const [status, setStatus] = useState<'idle' | 'submitted'>('idle');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // TODO: Connect this validation survey to the future form endpoint.
    setStatus('submitted');
  }

  return (
    <form className="mt-10 space-y-6" onSubmit={handleSubmit}>
      {surveyFields.map((field) => {
        const id = `${formId}-${field.id}`;

        if (field.type === 'select') {
          return (
            <div key={field.id}>
              <label className="block text-sm font-medium text-[#1D1D1F]" htmlFor={id}>
                {field.label}
              </label>
              <select className={fieldBaseClass} defaultValue="" id={id} name={field.id} required>
                <option disabled value="">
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
              <label className="block text-sm font-medium text-[#1D1D1F]" htmlFor={id}>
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
              <legend className="text-sm font-medium text-[#1D1D1F]">{field.label}</legend>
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
                      <span className="flex min-h-12 items-center justify-center rounded-2xl border border-[#D2D2D7] bg-[#F5F5F7] text-sm font-medium text-[#6E6E73] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:-translate-y-0.5 hover:border-[#86868B] hover:bg-white peer-checked:-translate-y-0.5 peer-checked:border-[#5856D6] peer-checked:bg-[#1D1D1F] peer-checked:text-white peer-checked:shadow-[0_12px_20px_-4px_rgba(0,0,0,0.12),0_4px_8px_-4px_rgba(0,0,0,0.08)] peer-focus-visible:ring-2 peer-focus-visible:ring-[#5856D6]/25">
                        {option}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-xs leading-5 text-[#6E6E73]">
                1 = barely useful, 5 = very useful.
              </p>
            </fieldset>
          );
        }

        return (
          <div key={field.id}>
            <label className="block text-sm font-medium text-[#1D1D1F]" htmlFor={id}>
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

      <div className="flex flex-col gap-4 pt-2 sm:flex-row sm:items-center">
        <button
          className="inline-flex min-h-12 items-center justify-center rounded-2xl border border-transparent bg-[#1D1D1F] px-6 py-3 text-sm font-medium text-white shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_rgba(255,255,255,0.2)_0_6px_0_-5px,rgba(0,0,0,0.18)_0_4px_10px_-5px] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#5856D6]/20"
          type="submit"
        >
          Share my workflow
        </button>
        {status === 'submitted' ? (
          <p className="text-sm font-medium text-[#5856D6]" role="status">
            Response stored locally. Endpoint integration will be connected later.
          </p>
        ) : (
          <p className="text-sm leading-6 text-[#6E6E73]">
            No payment, signup, or sales call required.
          </p>
        )}
      </div>
    </form>
  );
}
