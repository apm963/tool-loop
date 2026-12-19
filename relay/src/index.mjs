// Lambda entry point: wires the handler to Parameter Store and the network.
// The AWS SDK is part of the Lambda Node.js runtime, so it is not a dependency here.
// @ts-nocheck
import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { createHandler, selfProvisionedKeys } from './handler.mjs';
import { generateVapidKeys } from './webpush.mjs';

const ssm = new SSMClient({});
const Name = process.env.VAPID_PARAMETER;

export const handler = createHandler({
  loadKeys: selfProvisionedKeys({
    async read() {
      try {
        const result = await ssm.send(new GetParameterCommand({ Name, WithDecryption: true }));
        return result.Parameter?.Value ?? null;
      } catch (error) {
        if (error.name === 'ParameterNotFound') return null;
        throw error;
      }
    },
    async create(Value) {
      try {
        await ssm.send(new PutParameterCommand({ Name, Value, Type: 'SecureString', Overwrite: false }));
        return true;
      } catch (error) {
        if (error.name === 'ParameterAlreadyExists') return false;
        throw error;
      }
    },
    generate: generateVapidKeys,
  }),
  fetch: globalThis.fetch,
  now: () => Date.now(),
  subject: process.env.VAPID_SUBJECT,
  log: (entry) => console.log(JSON.stringify(entry)),
});
