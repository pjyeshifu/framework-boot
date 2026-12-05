import { z } from 'zod';
import { envelope } from './response';

export type ApiInput = {
  body?: z.ZodType;
  params?: z.ZodObject;
  query?: z.ZodObject;
};

type ApiDefinition = {
  path: string;
  input?: ApiInput;
  output: z.ZodType;
};

// output 描述公开响应的数据，值转换由处理器完成，供前后端复用同一校验。
export function defineApiContract<const T extends ApiDefinition>(
  definition: T & {
    output: z.ZodType<z.output<T['output']>, z.output<T['output']>>;
  },
) {
  return {
    ...definition,
    responseSchema: envelope<T['output']>(definition.output).extend({
      code: z.literal('OK'),
    }),
  };
}
