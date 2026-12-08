data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

data "aws_instance" "campusconnect" {
  instance_id = var.instance_id
}

data "aws_vpc" "campusconnect" {
  id = data.aws_subnet.campusconnect.vpc_id
}

data "aws_subnet" "campusconnect" {
  id = data.aws_instance.campusconnect.subnet_id
}

data "aws_security_group" "campusconnect" {
  id = tolist(data.aws_instance.campusconnect.vpc_security_group_ids)[0]
}

data "aws_vpc_security_group_rules" "campusconnect" {
  filter {
    name   = "group-id"
    values = [data.aws_security_group.campusconnect.id]
  }
}

output "aws_account_id" {
  description = "AWS Account ID owning the CampusConnect EC2 instance"
  value       = data.aws_caller_identity.current.account_id
}

output "aws_region" {
  description = "AWS region of the existing CampusConnect server"
  value       = data.aws_region.current.region
}

output "instance_id" {
  description = "Existing CampusConnect EC2 instance ID"
  value       = data.aws_instance.campusconnect.id
}

output "instance_state" {
  description = "Current state of the EC2 instance"
  value       = data.aws_instance.campusconnect.instance_state
}

output "instance_type" {
  description = "EC2 instance type"
  value       = data.aws_instance.campusconnect.instance_type
}

output "availability_zone" {
  description = "EC2 availability zone"
  value       = data.aws_instance.campusconnect.availability_zone
}

output "public_ip" {
  description = "Public IPv4 address of the CampusConnect EC2 instance"
  value       = data.aws_instance.campusconnect.public_ip
}

output "private_ip" {
  description = "Private IPv4 address of the CampusConnect EC2 instance"
  value       = data.aws_instance.campusconnect.private_ip
}

output "vpc_id" {
  description = "VPC ID containing the CampusConnect server"
  value       = data.aws_vpc.campusconnect.id
}

output "subnet_id" {
  description = "Subnet ID containing the CampusConnect server"
  value       = data.aws_subnet.campusconnect.id
}

output "security_group_id" {
  description = "Security Group ID attached to the CampusConnect EC2 instance"
  value       = data.aws_security_group.campusconnect.id
}

output "security_group_name" {
  description = "Security Group name attached to the CampusConnect EC2 instance"
  value       = data.aws_security_group.campusconnect.name
}

output "security_group_description" {
  description = "Security Group description"
  value       = data.aws_security_group.campusconnect.description
}

output "security_group_rule_ids" {
  description = "Discovered security group rule IDs attached to CampusConnect"
  value       = data.aws_vpc_security_group_rules.campusconnect.ids
}
