CREATE TABLE `platform_audit_heads` (
	`scope` varchar(16) NOT NULL,
	`last_seq` bigint unsigned NOT NULL,
	`last_hash` char(64) NOT NULL,
	CONSTRAINT `platform_audit_heads_scope` PRIMARY KEY(`scope`)
);
--> statement-breakpoint
CREATE TABLE `platform_audit_log` (
	`seq` bigint unsigned NOT NULL,
	`id` char(26) NOT NULL,
	`ts` datetime(3) NOT NULL,
	`actor_type` varchar(16) NOT NULL,
	`actor_id` char(26),
	`actor_label` varchar(255),
	`action` varchar(96) NOT NULL,
	`target_type` varchar(48),
	`target_id` varchar(96),
	`ip` varchar(45),
	`user_agent` varchar(255),
	`request_id` varchar(40),
	`metadata` json,
	`prev_hash` char(64) NOT NULL,
	`hash` char(64) NOT NULL,
	CONSTRAINT `platform_audit_log_seq` PRIMARY KEY(`seq`)
);
--> statement-breakpoint
CREATE TABLE `platform_settings` (
	`key` varchar(128) NOT NULL,
	`value` json NOT NULL,
	`updated_by` char(26),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `platform_settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `platform_storage` (
	`id` char(26) NOT NULL,
	`kind` varchar(16) NOT NULL,
	`status` enum('active','retired') NOT NULL DEFAULT 'active',
	`config` json NOT NULL,
	`secrets_enc` text NOT NULL,
	`access_key_id_hint` varchar(8) NOT NULL,
	`last_check_at` datetime(3),
	`last_check_ok` boolean,
	`last_check_detail` varchar(500),
	`created_by` char(26),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `platform_storage_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tenant_connections` (
	`tenant_id` char(26) NOT NULL,
	`db_name` varchar(64) NOT NULL,
	`db_user` varchar(32) NOT NULL,
	`db_password_enc` text NOT NULL,
	`data_key_enc` text NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tenant_connections_tenant_id` PRIMARY KEY(`tenant_id`),
	CONSTRAINT `uq_tenant_connections_db_name` UNIQUE(`db_name`)
);
--> statement-breakpoint
CREATE TABLE `tenant_overrides` (
	`tenant_id` char(26) NOT NULL,
	`key` varchar(128) NOT NULL,
	`value` json NOT NULL,
	`updated_by` char(26),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tenant_overrides_tenant_id_key_pk` PRIMARY KEY(`tenant_id`,`key`)
);
--> statement-breakpoint
CREATE TABLE `tenants` (
	`id` char(26) NOT NULL,
	`slug` varchar(63) NOT NULL,
	`name` varchar(120) NOT NULL,
	`status` enum('provisioning','active','suspended','pending_deletion','deleted') NOT NULL DEFAULT 'provisioning',
	`plan` varchar(32) NOT NULL DEFAULT 'free',
	`is_platform` boolean,
	`schema_version` varchar(191),
	`migrated_at` datetime(3),
	`suspended_at` datetime(3),
	`suspended_reason` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tenants_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_tenants_slug` UNIQUE(`slug`),
	CONSTRAINT `uq_tenants_platform` UNIQUE(`is_platform`)
);
--> statement-breakpoint
ALTER TABLE `tenant_connections` ADD CONSTRAINT `tenant_connections_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tenant_overrides` ADD CONSTRAINT `tenant_overrides_tenant_id_tenants_id_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_platform_audit_log_ts` ON `platform_audit_log` (`ts`);--> statement-breakpoint
CREATE INDEX `idx_platform_audit_log_action` ON `platform_audit_log` (`action`);