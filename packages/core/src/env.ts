export const env = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://poc:poc@127.0.0.1:25432/poc',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:26379',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://poc:poc@127.0.0.1:25673',
  kafkaBrokers: (process.env.KAFKA_BROKERS ?? '127.0.0.1:29092').split(','),
  sqsEndpoint: process.env.SQS_ENDPOINT ?? 'http://127.0.0.1:29324',
  targetUrl: process.env.TARGET_URL ?? 'http://127.0.0.1:4200',
  composeProject: process.env.COMPOSE_PROJECT ?? 'schedule-poc',
};
