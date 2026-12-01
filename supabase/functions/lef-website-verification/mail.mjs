export function verificationMail(job) {
  const site = job.brand === 'LEF Brasil' ? 'lef' : 'serviceflow';
  const link = 'https://campaigns.lef.tec.br/confirm-email/' + site + '/' + job.id + '/' + job.token;
  return {from:job.sender,to:[job.email],subject:'Confirme seu cadastro — '+job.brand,
    text:'Para confirmar que deseja receber novidades e convites da '+job.brand+', abra a página e pressione Confirmar.\n'+link};
}
