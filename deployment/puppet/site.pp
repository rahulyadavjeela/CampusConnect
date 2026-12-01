file { 'J:/projects/CampusConnect/deployment/puppet':
  ensure => directory,
}

file { 'J:/projects/CampusConnect/deployment/puppet/managed-by-puppet.txt':
  ensure  => file,
  content => "CampusConnect configuration is managed by Puppet.`n",
  require => File['J:/projects/CampusConnect/deployment/puppet'],
}