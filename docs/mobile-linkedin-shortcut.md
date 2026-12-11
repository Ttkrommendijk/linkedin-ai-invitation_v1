# Add to LEF CRM from LinkedIn

After the capture form is deployed on crm.lef.tec.br, set this up once on your iPhone in Apple Shortcuts.

1. Tap **+** to create a shortcut. Name it **Add to LEF CRM**.
2. In the shortcut’s **Details**, enable **Show in Share Sheet**. Set the accepted input types to **URLs** and **Text**.
3. Add **Get URLs from Input** and use **Shortcut Input** as its input.
4. Add **Get Item from List** and choose **First Item** from the URLs.
5. Add **URL Encode** and encode the item from the previous step.
6. Add **Text**. Type `https://crm.lef.tec.br/#capture?url=` and immediately after the equals sign insert the **URL Encoded Text** variable from step 5.
7. Add **Open URLs** using the **Text** result. Save the shortcut.

In LinkedIn, open a person’s profile and tap **More → Share via… → Add to LEF CRM**. Sign in if prompted. A single matching CRM profile opens directly. For a new contact, LEF automatically searches Lusha with the shared LinkedIn URL, saves the matched name and opens the contact. If the key is missing, the search finds no match, or a request fails, LEF opens the manual form. Configure your Lusha API key in the web CRM first. Search may use a credit. **Save without lookup** saves the displayed name, initially the LinkedIn username. To add an email or phone later, use **Lusha** on the saved contact.

The same shortcut also accepts LinkedIn company and school pages. If the page is already in CRM, its company details open. For a new company, enter its name and tap **Save company**.

To paste a link directly, open **Add LinkedIn profile** from **Persons** or **Companies** and tap **Continue** after pasting. To enter a company name without a link, use **Companies → Add company**. To create a company for a person without one, open the person's details and tap **Add company by LinkedIn link**. After saving or selecting the company, the CRM links it to the person and opens their record.
