import { BadRequestException } from '@nestjs/common';

export type PaginationInput = {
  limit?: number;
  offset?: number;
};

export type PaginationConfig = {
  defaultLimit: number;
  maxLimit: number;
};

export function normalizePagination(
  input: PaginationInput,
  config: PaginationConfig,
): { limit: number; offset: number; take: number } {
  const limit = input.limit ?? config.defaultLimit;
  const offset = input.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > config.maxLimit) {
    throw new BadRequestException(`limit must be an integer between 1 and ${config.maxLimit}`);
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new BadRequestException('offset must be a non-negative integer');
  }
  return { limit, offset, take: limit + 1 };
}

export function toPaginatedResponse<T>(
  rows: T[],
  page: { limit: number; offset: number },
): {
  items: T[];
  page: { limit: number; offset: number; hasMore: boolean };
} {
  return {
    items: rows.slice(0, page.limit),
    page: {
      limit: page.limit,
      offset: page.offset,
      hasMore: rows.length > page.limit,
    },
  };
}
