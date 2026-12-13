import { beforeEach, expect, test } from 'bun:test';
import { recoverJobs } from '../server/production/jobs';
import { stores } from '../server/store';
import { freshHome } from './helpers';

beforeEach(freshHome);

test('recoverJobs marks interrupted', () => {
  stores.jobs.put({ id: 'job_x', kind: 'produce', status: 'running', log: [], createdAt: '' });
  recoverJobs();
  expect(stores.jobs.get('job_x')!.status).toBe('failed');
  expect(stores.jobs.get('job_x')!.error).toBe('服务重启，任务中断');
});
