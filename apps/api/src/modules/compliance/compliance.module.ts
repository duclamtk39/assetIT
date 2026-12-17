import { Module } from '@nestjs/common'
import { ComplianceController } from './compliance.controller'
import { ComplianceService } from './compliance.service'
import { DocumentStorage } from './document-storage'
import { ControlCatalogueService } from './control-catalogue.service'

@Module({
  controllers: [ComplianceController],
  providers: [ComplianceService, ControlCatalogueService, DocumentStorage],
})
export class ComplianceModule {}
