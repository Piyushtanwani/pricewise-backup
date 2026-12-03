import { configureUnitTestEnvironment } from './testDbGuard';

// Establish fail-closed test isolation BEFORE any PrismaClient or app config loads.
configureUnitTestEnvironment();
