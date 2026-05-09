# BridgePay Server - Development Roadmap

## Phase 1: Database & Infrastructure
- [x] Clean up database schemas
    - [x] Drop custom `id` (ULID) and standardize on native MongoDB `_id`
    - [x] Prune redundant identity fields (`bvn`, `identification_number`, `kyc_level`, etc.)
    - [x] Refactor all services (`Auth`, `User`, `Transfer`, `KYC`) to use `_id` string references
- [x] Implement Email Notification System (Phase 1.2 Initiated)
    - [x] Login notifications (with IP tracking & security alerts)
    - [x] Registration / Welcome emails
    - [x] Inbound transfer alerts (SafeHaven & Internal/Book credits)
    - [x] Outbound transfer alerts
    - [x] Settings & Profile update confirmations
    - [x] Marketing email templates/infrastructure
- [x] IP Tracking & Trusted IPs
    - [x] Reusable `getUserIpAddress` utility
    - [x] `ip_addresses` tracking in User schema
    - [x] Real-time monitoring in 3-step auth flow

## Phase 2: Banking Integration & Consolidation
- [ ] Partner Bank Sync
    - [ ] Schedule/Hold meeting with partner bank dev team
    - [ ] Research best practices for balance consolidation
    - [ ] Implementation of consolidated balance logic

## Phase 3: Tier & KYC Overhaul
- [ ] Revisit entire Tier System architecture
- [ ] Research SafeHaven's tier handling logic for alignment
- [ ] Implement dynamic Tier System based on account type (Individual, Business, etc.)
- [ ] Integrate Tier limits into the Transfer flow (Validation logic)

---
*Note: This TODO list was generated based on the latest task requirements. We will pick these one by one.*
