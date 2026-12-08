# Standalone Puppet manifest for CampusConnect (run with: sudo puppet apply site.pp)

file { '/etc/campusconnect':
  ensure => directory,
  owner  => 'root',
  group  => 'root',
  mode   => '0755',
}

file { '/etc/campusconnect/managed-by-puppet.txt':
  ensure  => file,
  content => "CampusConnect configuration managed by Puppet.\n",
  owner   => 'root',
  group   => 'root',
  mode    => '0644',
  require => File['/etc/campusconnect'],
}

file { '/opt/campusconnect':
  ensure => directory,
  owner  => 'ubuntu',
  group  => 'ubuntu',
  mode   => '0755',
}

file { '/opt/campusconnect-data':
  ensure => directory,
  mode   => '0755',
}

file { '/opt/campusconnect-backups':
  ensure => directory,
  owner  => 'ubuntu',
  group  => 'ubuntu',
  mode   => '0755',
}

package { ['nginx', 'curl', 'sqlite3']:
  ensure => installed,
}

service { 'nginx':
  ensure  => running,
  enable  => true,
  require => Package['nginx'],
}

service { 'docker':
  ensure => running,
  enable => true,
}
