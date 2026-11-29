'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { surveyFields } from '../landing-content';

const fieldClass =
  'mt-2 w-full rounded-md border border-[#DEDECB] bg-white px-4 py-3 text-sm text-[#222222] transition placeholder:text-[#909090] hover:border-[#C1C1C0] focus:border-[#81ADEC] focus:outline-none focus:ring-2 focus:ring-[#81ADEC]/35';

export function PaperSurveyForm() {
  const formId = useId();
  const [status, setStatus] = useState<'idle' | 'submitted'>('idle');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // TODO: Wire this placeholder to the future validation survey endpoint.
    setStatus('submitted');
  }

  return (
    <form className="mt-8 space-y-6" onSubmit={handleSubmit}>
      {surveyFields.map((field) => {
        const id = `${formId}-${field.id}`;

        if (field.type === 'select') {
          return (
            <div key={field.id}>
              <label className="text-sm font-medium text-[#222222]" htmlFor={id}>
                {field.label}
              </label>
              <select className={fieldClass} id={id} name={field.id} defaultValue="" required>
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
              <label className="text-sm font-medium text-[#222222]" htmlFor={id}>
                {field.label}
              </label>
              <textarea
                className={`${fieldClass} min-h-28 resize-y leading-6`}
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
              <legend className="text-sm font-medium text-[#222222]">{field.label}</legend>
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
                      <span className="flex min-h-12 items-center justify-center rounded-md border border-[#DEDECB] bg-white text-sm font-medium text-[#666666] transition hover:border-[#81ADEC] hover:bg-[#F5F5F2] peer-checked:border-[#5D8CD7] peer-checked:bg-[#E8F1FE] peer-checked:text-[#222222] peer-checked:ring-2 peer-checked:ring-[#81ADEC]/35 peer-focus-visible:ring-2 peer-focus-visible:ring-[#81ADEC]">
                        {option}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-xs leading-5 text-[#666666]">
                1 = barely useful, 5 = very useful.
              </p>
            </fieldset>
          );
        }

        return (
          <div key={field.id}>
            <label className="text-sm font-medium text-[#222222]" htmlFor={id}>
              {field.label}
            </label>
            <input
              className={fieldClass}
              id={id}
              name={field.id}
              placeholder={field.placeholder}
              type="email"
            />
          </div>
        );
      })}

      <div className="border-t border-[#DEDECB] pt-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <button
            className="inline-flex min-h-12 items-center justify-center rounded-md bg-[#222222] px-5 py-3 text-sm font-medium text-[#FCFCF9] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FCFCF9] active:scale-[0.98]"
            type="submit"
          >
            Share my workflow
          </button>
          {status === 'submitted' ? (
            <p className="text-sm font-medium text-[#315F9D]" role="status">
              Response stored locally. Endpoint integration will be connected later.
            </p>
          ) : (
            <p className="text-sm leading-6 text-[#666666]">
              No payment, signup, or sales call required.
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
