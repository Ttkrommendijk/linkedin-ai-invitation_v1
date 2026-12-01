select cron.schedule('crm-outlook-contact-notes','*/5 * * * *','select crm_outlook.run()');
