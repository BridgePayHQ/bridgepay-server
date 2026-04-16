import { Command } from 'nestjs-command';
import { Injectable, Logger } from '@nestjs/common';

/**
 * CLI seed commands.
 * Seeder dependencies are injected here as each Phase completes and
 * the relevant schemas become available. See overhaul.md for the phase plan.
 */
@Injectable()
export class SeedCommand {
  private readonly logger = new Logger(SeedCommand.name);

  @Command({
    command: 'seed:all',
    describe: 'Run all seeders',
  })
  seedAll() {
    this.logger.log(
      'seed:all — no seeders registered yet. Add seeders as phases complete.',
    );
  }
}
